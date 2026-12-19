import { execFile } from "node:child_process";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { Effect } from "effect";
import { attempt, io } from "@site/effect";

const execFileAsync = promisify(execFile);
const README_CAP = 12_000;
const ARTICLE_CAP = 8_000;
const MAX_REDIRECTS = 5;
const MAX_ARTICLE_BYTES = 512 * 1024;
const EXPAND_TIMEOUT_MS = 15_000;
const ARTICLE_TIMEOUT_MS = 20_000;
const ARTICLE_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const GITHUB_SEGMENT = /^[A-Za-z0-9._-]+$/u;

// Expected absence (the resource genuinely is not there) must stay a null; a
// systemic break (missing binary, expired auth, rate limit, network) must
// propagate so the item lands in the pipeline's error state and retries next run.
function isAbsentResource(error) {
  const cause = error.cause ?? error;
  // ENOENT for a missing file is absence; for a spawned binary it is a systemic break.
  if (cause.code === "ENOENT") return !/^spawn/u.test(cause.syscall ?? "");
  const body = `${cause.stdout ?? ""}\n${cause.stderr ?? ""}\n${cause.message ?? ""}`;
  return /HTTP 404|Not Found/iu.test(body);
}

function isPrivateIpv4Octets(a, b, c) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function parseIpv6Groups(address) {
  const clean = address.split("%")[0].toLowerCase();
  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const parsePart = (part) => {
    if (!part) return [];
    const tokens = part.split(":");
    const groups = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes(".")) {
        if (i !== tokens.length - 1 || isIP(token) !== 4) return null;
        const [a, b, c, d] = token.split(".").map(Number);
        groups.push((a << 8) | b, (c << 8) | d);
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = parsePart(halves[0]);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parsePart(halves[1]);
  if (!right || left.length + right.length >= 8) return null;
  return [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}

export function isPrivateIp(address) {
  const clean = address.split("%")[0];
  const version = isIP(clean);
  if (version === 4) {
    const [a, b, c] = clean.split(".").map(Number);
    return isPrivateIpv4Octets(a, b, c);
  }
  if (version === 6) {
    const groups = parseIpv6Groups(clean);
    if (!groups) return true;
    const isAllZeroPrefix = groups.slice(0, 5).every((group) => group === 0);
    if (isAllZeroPrefix && groups[5] === 0 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
      return true;
    }
    // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), and NAT64 (64:ff9b::/96)
    const embedsIpv4 =
      (isAllZeroPrefix && (groups[5] === 0xffff || groups[5] === 0)) ||
      (groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0));
    if (embedsIpv4) {
      return isPrivateIpv4Octets(groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8);
    }
    const first = groups[0];
    return (
      (first & 0xfe00) === 0xfc00 ||
      (first & 0xffc0) === 0xfe80 ||
      (first & 0xffc0) === 0xfec0 ||
      (first & 0xff00) === 0xff00
    );
  }
  return true;
}

export function parsePublicHttpUrl(rawUrl, base) {
  if (typeof rawUrl !== "string" || !URL.canParse(rawUrl, base)) return null;
  const url = new URL(rawUrl, base);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  const literal = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (
    !literal ||
    literal === "localhost" ||
    literal.endsWith(".localhost") ||
    literal.endsWith(".local") ||
    literal.endsWith(".internal") ||
    literal.endsWith(".home.arpa")
  ) {
    return null;
  }
  if (isIP(literal) !== 0 && isPrivateIp(literal)) return null;
  return { url, host: literal };
}

function verifyPublicHost(host, lookup) {
  if (isIP(host) !== 0) return Effect.succeed(!isPrivateIp(host));
  return io("link.dns", () => lookup(host, { all: true, verbatim: true })).pipe(
    Effect.map((records) => Array.isArray(records) && records.length > 0 && records.every((r) => !isPrivateIp(r.address))),
  );
}

function discardBody(response) {
  response.body?.cancel?.().catch(() => {});
}

function fetchPublicResponse(rawUrl, { method, headers, timeoutMs, operation, fetchImpl, lookup }) {
  return Effect.gen(function* () {
    let current = parsePublicHttpUrl(rawUrl);
    if (!current) {
      yield* Effect.logWarning(`链接跳过（不允许的 URL 或私有地址）: ${rawUrl}`);
      return null;
    }

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const allowed = yield* verifyPublicHost(current.host, lookup);
      if (!allowed) {
        yield* Effect.logWarning(`链接跳过（解析到私有或保留地址）: ${current.url.href}`);
        return null;
      }

      const response = yield* io(operation, (signal) =>
        fetchImpl(current.url.href, {
          method,
          headers,
          redirect: "manual",
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        }),
      );

      if (!REDIRECT_STATUSES.has(response.status)) {
        return { url: current.url.href, response };
      }

      const location = response.headers.get("location");
      discardBody(response);
      if (!location) return { url: current.url.href, response };
      if (hop === MAX_REDIRECTS) {
        yield* Effect.logWarning(`链接跳过（重定向超过 ${MAX_REDIRECTS} 次）: ${rawUrl}`);
        return null;
      }

      const next = parsePublicHttpUrl(location, current.url);
      if (!next) {
        yield* Effect.logWarning(`链接跳过（重定向目标不允许）: ${location}`);
        return null;
      }
      current = next;
    }

    return null;
  });
}

async function readBoundedText(response, maxBytes) {
  if (!response.body) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let bytesRead = 0;
  let text = "";
  try {
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - bytesRead;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      bytesRead += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
      if (value.byteLength >= remaining) break;
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.cancel().catch(() => {});
  }
}

function parseGithubRepo(rawUrl) {
  if (typeof rawUrl !== "string" || !URL.canParse(rawUrl)) return null;
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.hostname.toLowerCase() !== "github.com") return null;
  const [owner, rawRepo] = parsed.pathname.split("/").filter(Boolean);
  if (!owner || !rawRepo) return null;
  const repo = rawRepo.replace(/\.git$/u, "");
  if (!GITHUB_SEGMENT.test(owner) || !GITHUB_SEGMENT.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return `${owner}/${repo}`;
}

export function expandUrl(shortUrl, { fetchImpl = fetch, lookup = dnsLookup } = {}) {
  return fetchPublicResponse(shortUrl, {
    method: "HEAD",
    timeoutMs: EXPAND_TIMEOUT_MS,
    operation: "link.expand",
    fetchImpl,
    lookup,
  }).pipe(
    Effect.map((result) => {
      if (!result) return null;
      discardBody(result.response);
      return result.url;
    }),
  );
}

export function classifyUrl(url) {
  if (parseGithubRepo(url)) return "github";
  if (typeof url === "string" && URL.canParse(url)) {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      (host === "x.com" || host === "www.x.com") &&
      parsed.pathname.startsWith("/i/article/")
    ) {
      return "x-article";
    }
  }
  return "article";
}

export function fetchGithubRepo(url, { exec = execFileAsync } = {}) {
  const fullName = parseGithubRepo(url);
  if (!fullName) return Effect.succeed(null);
  return Effect.gen(function* () {
    const [meta, readme] = yield* Effect.all(
      [
        io("link.github.metadata", (signal) => exec("gh", ["api", `repos/${fullName}`], { signal })),
        io("link.github.readme", (signal) =>
          exec("gh", ["api", `repos/${fullName}/readme`, "-H", "Accept: application/vnd.github.raw"], { signal }),
        ),
      ],
      { concurrency: 2 },
    );
    const metaJson = yield* attempt("link.github.json", () => JSON.parse(meta.stdout));
    return {
      fullName,
      description: metaJson.description ?? "",
      stars: metaJson.stargazers_count ?? 0,
      language: metaJson.language ?? "",
      createdAt: metaJson.created_at ?? "",
      pushedAt: metaJson.pushed_at ?? "",
      readme: readme.stdout.slice(0, README_CAP),
      readmeTruncated: readme.stdout.length > README_CAP,
    };
  }).pipe(
    Effect.catch((error) =>
      isAbsentResource(error)
        ? Effect.logWarning(`链接跳过（资源不存在）: ${fullName}`).pipe(Effect.as(null))
        : Effect.fail(error),
    ),
  );
}

export function fetchArticleText(url, { fetchImpl = fetch, lookup = dnsLookup } = {}) {
  return Effect.gen(function* () {
    const result = yield* fetchPublicResponse(url, {
      method: "GET",
      headers: { "User-Agent": ARTICLE_USER_AGENT },
      timeoutMs: ARTICLE_TIMEOUT_MS,
      operation: "link.article",
      fetchImpl,
      lookup,
    });
    if (!result) return "";
    const html = yield* io("link.article.body", () => readBoundedText(result.response, MAX_ARTICLE_BYTES));
    return html
      .replace(/<script[\s\S]*?<\/script>/giu, " ")
      .replace(/<style[\s\S]*?<\/style>/giu, " ")
      .replace(/<[^>]+>/gu, " ")
      .replace(/&nbsp;/gu, " ")
      .replace(/&amp;/gu, "&")
      .replace(/&lt;/gu, "<")
      .replace(/&gt;/gu, ">")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, ARTICLE_CAP);
  });
}

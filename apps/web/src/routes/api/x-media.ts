import { createFileRoute } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { io } from "@site/effect";

import { getPublicDatabase } from "@/lib/public-database";

const MEDIA_HOST = "video.twimg.com";
const VIDEO_PATH = /^\/(?:amplify_video|ext_tw_video|tweet_video)\/.*\.mp4$/u;
const SINGLE_BYTE_RANGE = /^bytes=(?:(\d{1,12})-(\d{1,12})?|-(\d{1,12}))$/u;
const FORWARDED_HEADERS = [
  "accept-ranges",
  "content-length",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
];
// 超时只覆盖"发起请求到响应头返回"：视频体随后长时间流式传输是正常情况，
// 不能被固定时限掐断；字节上限由 Content-Length 预检与流式计费共同约束。
const UPSTREAM_TIMEOUT_MS = 15_000;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const MEDIA_CACHE_CONTROL = "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800";
const NEGATIVE_CACHE_CONTROL = "public, s-maxage=60";

const videoUrlRowSchema = Schema.Struct({ url: Schema.String });
let allowedVideoUrls: Set<string> | null = null;

function jsonError(message: string, status: number, cacheControl?: string) {
  return Response.json(
    { error: message },
    {
      status,
      headers: cacheControl ? { "Cache-Control": cacheControl } : undefined,
    },
  );
}

function parseVideoUrl(value: string, base?: URL): URL | null {
  const url = URL.parse(value, base);
  if (!url) return null;
  return url.protocol === "https:"
    && url.hostname === MEDIA_HOST
    && url.port === ""
    && url.username === ""
    && url.password === ""
    && VIDEO_PATH.test(url.pathname)
    ? url
    : null;
}

function getAllowedVideoUrls(): Set<string> {
  if (allowedVideoUrls) return allowedVideoUrls;
  const rows = getPublicDatabase()
    .prepare(
      `SELECT DISTINCT json_extract(m.value, '$.videoUrl') AS url
       FROM curation_items, json_each(content_json, '$.media') AS m
       WHERE json_extract(m.value, '$.videoUrl') IS NOT NULL`,
    )
    .all();
  const urls = new Set<string>();
  for (const row of rows) {
    const parsed = parseVideoUrl(Schema.decodeUnknownSync(videoUrlRowSchema)(row).url);
    if (parsed) urls.add(parsed.href);
  }
  allowedVideoUrls = urls;
  return urls;
}

function parseSingleByteRange(raw: string): string | null {
  const match = SINGLE_BYTE_RANGE.exec(raw.trim());
  if (!match) return null;
  const [, startText, endText, suffixText] = match;
  if (suffixText !== undefined) {
    const suffix = Number(suffixText);
    return suffix > 0 ? `bytes=-${suffix}` : null;
  }
  const start = Number(startText);
  if (endText === undefined) return `bytes=${start}-`;
  const end = Number(endText);
  return start <= end ? `bytes=${start}-${end}` : null;
}

function isAllowedMediaContentType(value: string | null): boolean {
  if (!value) return false;
  return value.split(";", 1)[0]?.trim().toLowerCase() === "video/mp4";
}

function parseContentLength(value: string | null): number | "invalid" | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!/^\d+$/u.test(trimmed)) return "invalid";
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : "invalid";
}

export function limitMediaStream(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  onOverflow: () => void,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let totalBytes = 0;
  return new ReadableStream<Uint8Array>({
    start() {
      reader = body.getReader();
    },
    async pull(controller) {
      if (!reader) return;
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        onOverflow();
        await reader.cancel();
        controller.error(new Error("视频体积超出代理限制。"));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader?.cancel(reason);
    },
  });
}

function fetchUpstreamOnce(url: URL, headers: Headers, method: "GET" | "HEAD", transportSignal: AbortSignal) {
  return io("x-media.headers", (signal) => fetch(url, {
    headers, method, redirect: "manual", signal: AbortSignal.any([transportSignal, signal]),
  })).pipe(
    Effect.timeoutOrElse({ duration: UPSTREAM_TIMEOUT_MS, orElse: () => Effect.fail(new Error("视频源响应头超时。")) }),
  );
}

function getMediaUrl(request: Request): URL | null {
  const requestUrl = URL.parse(request.url);
  if (!requestUrl) return null;
  const entries = [...requestUrl.searchParams.entries()];
  if (entries.length !== 1 || entries[0]?.[0] !== "url") return null;
  const value = entries[0][1];
  if (!value) return null;
  const parsed = parseVideoUrl(value);
  if (!parsed) return null;
  return getAllowedVideoUrls().has(parsed.href) ? parsed : null;
}

// 重定向目标必须继续落在 video.twimg.com 的受控 MP4 路径且无自定义端口/凭据，
// 避免放宽到任意 *.twimg.com 或外站。
function getRedirectUrl(location: string | null, base: URL): URL | null {
  return location ? parseVideoUrl(location, base) : null;
}

function fetchUpstream(mediaUrl: URL, headers: Headers, method: "GET" | "HEAD", signal: AbortSignal) {
  return Effect.gen(function* () {
    const first = yield* fetchUpstreamOnce(mediaUrl, headers, method, signal);
    if (first.status < 300 || first.status >= 400) return first;

    const target = getRedirectUrl(first.headers.get("location"), mediaUrl);
    yield* io("x-media.discard-redirect", () => first.body?.cancel() ?? Promise.resolve());
    if (!target) return null;
    const second = yield* fetchUpstreamOnce(target, headers, method, signal);
    // 第二跳仍是重定向则不再跟随，避免被多跳链带出 CDN 域。
    if (second.status >= 300 && second.status < 400) {
      yield* io("x-media.discard-redirect", () => second.body?.cancel() ?? Promise.resolve());
      return null;
    }
    return second;
  });
}

async function proxyMedia(request: Request, method: "GET" | "HEAD") {
  const mediaUrl = getMediaUrl(request);
  if (!mediaUrl) return jsonError("不支持的视频地址。", 400, NEGATIVE_CACHE_CONTROL);

  const headers = new Headers();
  const rawRange = request.headers.get("range");
  if (rawRange !== null) {
    const normalizedRange = parseSingleByteRange(rawRange);
    if (!normalizedRange) return jsonError("不支持的 Range 请求头。", 400, NEGATIVE_CACHE_CONTROL);
    headers.set("range", normalizedRange);
  }

  const overflowController = new AbortController();
  const transportSignal = AbortSignal.any([request.signal, overflowController.signal]);
  const outcome = await Effect.runPromise(
    fetchUpstream(mediaUrl, headers, method, transportSignal).pipe(
      Effect.map((response) => ({ ok: true as const, response })),
      Effect.catchCause(() => Effect.succeed({ ok: false as const })),
    ),
    { signal: request.signal },
  );
  if (!outcome.ok) return jsonError("视频源暂时无法连接。", 502);

  const upstream = outcome.response;
  if (!upstream) return jsonError("视频地址的重定向目标不受支持。", 502);

  if (upstream.status === 404) {
    await upstream.body?.cancel();
    return jsonError("视频源不存在。", 404, NEGATIVE_CACHE_CONTROL);
  }
  if (upstream.status === 416) {
    await upstream.body?.cancel();
    const rangeHeaders = new Headers({
      "Cache-Control": NEGATIVE_CACHE_CONTROL,
      "x-content-type-options": "nosniff",
    });
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) rangeHeaders.set("content-range", contentRange);
    return new Response(null, { headers: rangeHeaders, status: 416, statusText: upstream.statusText });
  }
  if (upstream.status < 200 || upstream.status >= 300) {
    await upstream.body?.cancel();
    return jsonError("视频源暂时无法读取。", 502);
  }

  if (!isAllowedMediaContentType(upstream.headers.get("content-type"))) {
    await upstream.body?.cancel();
    return jsonError("视频源响应类型不受支持。", 502);
  }

  const contentLength = parseContentLength(upstream.headers.get("content-length"));
  if (contentLength === "invalid") {
    await upstream.body?.cancel();
    return jsonError("视频源响应头无效。", 502);
  }
  if (contentLength !== null && contentLength > MAX_MEDIA_BYTES) {
    await upstream.body?.cancel();
    return jsonError("视频体积超出代理限制。", 413, NEGATIVE_CACHE_CONTROL);
  }

  const responseHeaders = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  responseHeaders.set("cache-control", MEDIA_CACHE_CONTROL);
  responseHeaders.set("x-content-type-options", "nosniff");

  if (method === "HEAD") {
    await upstream.body?.cancel();
    return new Response(null, {
      headers: responseHeaders,
      status: upstream.status,
      statusText: upstream.statusText,
    });
  }

  const body = upstream.body
    ? limitMediaStream(upstream.body, MAX_MEDIA_BYTES, () => overflowController.abort())
    : null;
  return new Response(body, {
    headers: responseHeaders,
    status: upstream.status,
    statusText: upstream.statusText,
  });
}

export const Route = createFileRoute("/api/x-media")({
  server: {
    handlers: {
      GET: ({ request }) => proxyMedia(request, "GET"),
      HEAD: ({ request }) => proxyMedia(request, "HEAD"),
    },
  },
});

import { createServerEntry, createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";

import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
  type CachedPayload,
} from "@/server/http-cache";

const AI_NEWS_SSR_TTL_MS = 120_000;
const SAFE_SEGMENT = "[A-Za-z0-9_-]{1,64}";
const AI_NEWS_DETAIL_RE = new RegExp(`^/ai-news/${SAFE_SEGMENT}$`, "u");
const STATIC_DETAIL_RE = new RegExp(`^/(?:curation|design|prompts|open-source)/${SAFE_SEGMENT}$`, "u");
const STREAM_ERROR_CLASS_BYTES = Buffer.from("curation-home__stream-error");
const STREAM_ERROR_SCRIPT_BYTES = Buffer.from("$RX(");

const ssrHtmlCache = new HttpResponseCache(256);
const ssrInFlight = new Map<string, Promise<CachedPayload | null>>();

const baseFetch = createStartHandler(defaultStreamHandler);

/**
 * 公开无状态 SSR 页面缓存策略：无 per-request nonce、无用户 cookie 分支。
 * 首页与每日动态采用 120 秒 TTL（对齐 Supabase 增量缓存窗口）；随部署冻结的
 * 策展/设计/抖音/提示词/开源页面采用有界 LRU 缓存。其余路径（API、_serverFn、
 * 异常查询参数重定向等）一律旁路。
 */
export function resolveSsrHtmlCacheTtlMs(url: URL): number | null {
  const { pathname, search, searchParams } = url;

  if (pathname === "/" || pathname === "/ai-news" || pathname === "/ai-news/" || AI_NEWS_DETAIL_RE.test(pathname)) {
    return search === "" ? AI_NEWS_SSR_TTL_MS : null;
  }

  if (pathname === "/prompts" || pathname === "/prompts/") {
    if (search === "") return Number.POSITIVE_INFINITY;
    return searchParams.size === 1 && searchParams.has("tag") ? Number.POSITIVE_INFINITY : null;
  }

  if (pathname === "/curation" || pathname === "/curation/") {
    if (search === "") return Number.POSITIVE_INFINITY;
    const keys = [...searchParams.keys()];
    return keys.every((key) => key === "tag" || key === "month") && keys.length <= 2
      ? Number.POSITIVE_INFINITY
      : null;
  }

  if (
    pathname === "/design"
    || pathname === "/design/"
    || pathname === "/douyin"
    || pathname === "/douyin/"
    || pathname === "/open-source"
    || pathname === "/open-source/"
    || STATIC_DETAIL_RE.test(pathname)
  ) {
    return search === "" ? Number.POSITIVE_INFINITY : null;
  }

  return null;
}

function acceptsHtml(request: Request): boolean {
  if (request.headers.has("x-tsr-serverfn")) return false;
  const accept = request.headers.get("accept");
  if (!accept) return true;
  const lower = accept.toLowerCase();
  return lower.includes("text/html") || lower.includes("*/*");
}

function isCacheableHtmlResponse(response: Response): boolean {
  if (response.status !== 200) return false;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("text/html")) return false;
  if (response.headers.has("set-cookie")) return false;
  const cacheControl = response.headers.get("cache-control")?.toLowerCase() ?? "";
  if (cacheControl.includes("no-store") || cacheControl.includes("private")) return false;
  return true;
}

function hasStreamErrorMarkup(bytes: Uint8Array<ArrayBuffer>): boolean {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.includes(STREAM_ERROR_CLASS_BYTES) || view.includes(STREAM_ERROR_SCRIPT_BYTES);
}

export function clearSsrHtmlCache() {
  ssrHtmlCache.clear();
  ssrInFlight.clear();
}

export async function handleServerRequest(
  request: Request,
  delegate: (req: Request) => Response | Promise<Response> = baseFetch,
  options: { bypassCache?: boolean } = {},
): Promise<Response> {
  const bypassCache = options.bypassCache ?? isHttpCacheDisabled();
  if (bypassCache || (request.method !== "GET" && request.method !== "HEAD") || !acceptsHtml(request)) {
    return delegate(request);
  }

  const url = URL.parse(request.url);
  if (!url) return delegate(request);

  const ttlMs = resolveSsrHtmlCacheTtlMs(url);
  if (ttlMs === null) return delegate(request);

  const cacheKey = `${url.pathname}${url.search}`;
  const cached = ssrHtmlCache.peek(cacheKey);
  if (cached) return buildCachedHttpResponse(request, cached);

  // 冷启动 HEAD 不触发整页缓存填充，直接透传给框架。
  if (request.method === "HEAD") return delegate(request);

  const pending = ssrInFlight.get(cacheKey);
  if (pending) {
    const filled = await pending;
    if (filled) return buildCachedHttpResponse(request, filled);
    return delegate(request);
  }

  let resolveInFlight!: (payload: CachedPayload | null) => void;
  const flightPromise = new Promise<CachedPayload | null>((resolve) => {
    resolveInFlight = resolve;
  });
  ssrInFlight.set(cacheKey, flightPromise);

  let handedOffToBackground = false;
  try {
    const response = await delegate(request);
    if (!isCacheableHtmlResponse(response)) {
      resolveInFlight(null);
      return response;
    }

    if (response.body) {
      const [clientStream, cacheStream] = response.body.tee();
      const headers = response.headers;
      const status = response.status;
      handedOffToBackground = true;
      void new Response(cacheStream)
        .arrayBuffer()
        .then((buffer) => {
          const bytes = new Uint8Array(buffer);
          if (hasStreamErrorMarkup(bytes)) {
            resolveInFlight(null);
            return;
          }
          const payload = createCachedPayload(bytes, { headers, status });
          ssrHtmlCache.set(cacheKey, payload, ttlMs);
          resolveInFlight(payload);
        })
        .catch(() => {
          resolveInFlight(null);
        })
        .finally(() => {
          ssrInFlight.delete(cacheKey);
        });
      return new Response(clientStream, { headers, status });
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (hasStreamErrorMarkup(bytes)) {
      resolveInFlight(null);
      return new Response(bytes, { headers: response.headers, status: response.status });
    }

    const payload = createCachedPayload(bytes, { headers: response.headers, status: response.status });
    ssrHtmlCache.set(cacheKey, payload, ttlMs);
    resolveInFlight(payload);
    return buildCachedHttpResponse(request, payload);
  } catch (error) {
    resolveInFlight(null);
    throw error;
  } finally {
    if (!handedOffToBackground) ssrInFlight.delete(cacheKey);
  }
}

export default createServerEntry({
  fetch(request) {
    return handleServerRequest(request);
  },
});

import { Effect, Result, Schema } from "effect";

import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

/** 动态信息流响应共用的 CDN 缓存头（每日动态详情 JSON、RSS、sitemap 等）。 */
export const PUBLIC_FEED_CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=86400";

/** 随部署冻结的只读信息流缓存头（新部署由 Vercel 自动失效）。 */
export const STATIC_FEED_CACHE_CONTROL = "public, max-age=60, s-maxage=31536000, stale-while-revalidate=86400";

const CANONICAL_UINT_PATTERN = /^(?:0|[1-9]\d*)$/u;
const DEFAULT_ROUTE_CACHE_ENTRIES = 128;

type PaginatedFeedConfig<Extra = undefined> = {
  /** 除 offset/limit 外允许出现的查询参数名；未声明或重复的参数一律拒绝。 */
  allowedParams?: readonly string[];
  /** 进程内响应缓存 TTL（毫秒）；默认随部署不可变（Infinity），动态流可设短 TTL（如 45_000）。 */
  cacheTtlMs?: number;
  /** 进程内响应缓存最大条目数。 */
  maxCacheEntries?: number;
  /** 每页固定档位（与客户端 PAGE_SIZE 一致）。 */
  pageStep: number;
  maxOffset?: number;
  /** 可选额外查询参数校验：返回规范化键与值，或直接返回错误响应（如 400）。 */
  parseExtra?: (url: URL) => { key: string; value: Extra } | Response;
  /** 读取一页数据的实现，签名 (offset, limit) 或 (offset, limit, extra)。 */
  readPage: (offset: number, limit: number, extra: Extra) => Effect.Effect<unknown, Error>;
  /** 日志与 500 文案使用的板块名。 */
  label: string;
};

function badPaginationResponse() {
  return Response.json(
    { error: "分页参数无效。" },
    { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
  );
}

/**
 * 信息流分页接口的公共骨架：只放行声明的查询参数、拒绝重复键、要求规范十进制整数且
 * offset 必须对齐步长、limit（如传入）必须等于步长，避免随机分页参数或未知 query 绕过
 * CDN 打穿数据源；400 响应带短负向缓存，错误体统一为站内 { error } JSON。
 * Schema 与进程内响应缓存（预序列化 UTF-8 + 懒压缩 + ETag/304）在创建路由时构造一次并复用。
 */
export function createPaginatedFeedRoute<Extra = undefined>({
  allowedParams = [],
  cacheTtlMs = Number.POSITIVE_INFINITY,
  maxCacheEntries = DEFAULT_ROUTE_CACHE_ENTRIES,
  pageStep,
  maxOffset = 10_000,
  parseExtra,
  readPage,
  label,
}: PaginatedFeedConfig<Extra>) {
  const allowedKeys = new Set(["limit", "offset", ...allowedParams]);
  const uintFromString = Schema.String.check(Schema.isPattern(CANONICAL_UINT_PATTERN)).pipe(
    Schema.decodeTo(Schema.NumberFromString),
  );
  const querySchema = Schema.Struct({
    limit: uintFromString
      .check(Schema.isInt())
      .check(Schema.isGreaterThanOrEqualTo(pageStep))
      .check(Schema.isLessThanOrEqualTo(pageStep))
      .pipe(Schema.withDecodingDefaultType(Effect.sync(() => pageStep))),
    offset: uintFromString
      .check(Schema.isInt())
      .check(Schema.isGreaterThanOrEqualTo(0))
      .check(Schema.isLessThanOrEqualTo(maxOffset))
      .pipe(Schema.withDecodingDefaultType(Effect.sync(() => 0))),
  });
  const responseCache = new HttpResponseCache(maxCacheEntries);
  const cacheControl = Number.isFinite(cacheTtlMs) ? PUBLIC_FEED_CACHE_CONTROL : STATIC_FEED_CACHE_CONTROL;

  return async function GET(request: Request) {
    const url = URL.parse(request.url);
    if (!url) return badPaginationResponse();

    let extraKey = "";
    let extraValue = undefined as Extra;
    if (parseExtra) {
      const parsedExtra = parseExtra(url);
      if (parsedExtra instanceof Response) return parsedExtra;
      extraKey = parsedExtra.key;
      extraValue = parsedExtra.value;
    }

    const params: Record<string, string> = {};
    const seen = new Set<string>();
    for (const [key, value] of url.searchParams.entries()) {
      if (!allowedKeys.has(key) || seen.has(key)) return badPaginationResponse();
      seen.add(key);
      if (key === "limit" || key === "offset") params[key] = value;
    }

    const query = Schema.decodeUnknownResult(querySchema)(params);
    if (Result.isFailure(query) || query.success.offset % pageStep !== 0) {
      return badPaginationResponse();
    }

    const offset = query.success.offset;
    const cacheKey = extraKey ? `${offset}:${extraKey}` : String(offset);
    const bypassCache = isHttpCacheDisabled();

    try {
      const payload = await responseCache.getOrFill(
        cacheKey,
        cacheTtlMs,
        async () => {
          const effect = parseExtra
            ? readPage(offset, pageStep, extraValue)
            : (readPage as (o: number, l: number) => Effect.Effect<unknown, Error>)(offset, pageStep);
          const data = await Effect.runPromise(
            effect,
            bypassCache ? { signal: request.signal } : undefined,
          );
          return createCachedPayload(JSON.stringify(data), {
            headers: {
              "Cache-Control": cacheControl,
              "Content-Type": "application/json",
            },
          });
        },
        { bypassCache },
      );
      if (!payload) return Response.json({ error: `暂时无法加载更多${label}。` }, { status: 500 });
      return buildCachedHttpResponse(request, payload);
    } catch (error) {
      console.error(`读取${label}分页失败`, error);
      return Response.json({ error: `暂时无法加载更多${label}。` }, { status: 500 });
    }
  };
}

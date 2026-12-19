import { Effect, Result, Schema } from "effect";

import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";

/** 公开信息流响应共用的 CDN 缓存头（列表与详情 JSON、RSS 一致）。 */
export const PUBLIC_FEED_CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=600";

const CANONICAL_UINT_PATTERN = /^(?:0|[1-9]\d*)$/u;

type PaginatedFeedConfig = {
  /** 除 offset/limit 外允许出现的查询参数名；未声明或重复的参数一律拒绝。 */
  allowedParams?: readonly string[];
  /** 每页固定档位（与客户端 PAGE_SIZE 一致）。 */
  pageStep: number;
  maxOffset?: number;
  /** 读取一页数据的实现，签名 (offset, limit)。 */
  readPage: (offset: number, limit: number) => Effect.Effect<unknown, Error>;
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
 */
export function createPaginatedFeedRoute({
  allowedParams = [],
  pageStep,
  maxOffset = 10_000,
  readPage,
  label,
}: PaginatedFeedConfig) {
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

  return async function GET(request: Request) {
    const url = URL.parse(request.url);
    if (!url) return badPaginationResponse();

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

    try {
      return Response.json(
        await Effect.runPromise(readPage(query.success.offset, pageStep), { signal: request.signal }),
        { headers: { "Cache-Control": PUBLIC_FEED_CACHE_CONTROL } },
      );
    } catch (error) {
      console.error(`读取${label}分页失败`, error);
      return Response.json({ error: `暂时无法加载更多${label}。` }, { status: 500 });
    }
  };
}

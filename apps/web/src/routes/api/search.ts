import { createFileRoute } from "@tanstack/react-router";
import { Effect, Result, Schema } from "effect";

import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import { searchSiteArchive } from "@/lib/site-search.server";
import {
  SITE_SEARCH_DEFAULT_LIMIT,
  SITE_SEARCH_MAX_LIMIT,
  SITE_SEARCH_MAX_QUERY_LENGTH,
  SITE_SEARCH_SCOPES,
} from "@/lib/site-search-types";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const SEARCH_CACHE_CONTROL = "public, max-age=30, s-maxage=300, stale-while-revalidate=600";
const SEARCH_CACHE_TTL_MS = 30_000;
const CANONICAL_UINT_PATTERN = /^(?:0|[1-9]\d*)$/u;
const ALLOWED_KEYS = new Set(["q", "scope", "limit"]);

const searchParamsSchema = Schema.Struct({
  limit: Schema.String.check(Schema.isPattern(CANONICAL_UINT_PATTERN))
    .pipe(Schema.decodeTo(Schema.NumberFromString))
    .check(Schema.isInt())
    .check(Schema.isGreaterThanOrEqualTo(1))
    .check(Schema.isLessThanOrEqualTo(SITE_SEARCH_MAX_LIMIT))
    .pipe(Schema.withDecodingDefaultType(Effect.sync(() => SITE_SEARCH_DEFAULT_LIMIT))),
  q: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(SITE_SEARCH_MAX_QUERY_LENGTH)),
  scope: Schema.Literals(SITE_SEARCH_SCOPES).pipe(
    Schema.withDecodingDefaultType(Effect.sync(() => "all" as const)),
  ),
});

const decodeSearchParams = Schema.decodeUnknownResult(searchParamsSchema);
const searchResponseCache = new HttpResponseCache(256);

function badSearchResponse() {
  return Response.json(
    { error: "搜索参数无效。" },
    { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
  );
}

export const Route = createFileRoute("/api/search")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = URL.parse(request.url);
        if (!url) return badSearchResponse();

        const rawParams: Record<string, string> = {};
        const seen = new Set<string>();
        for (const [key, value] of url.searchParams.entries()) {
          if (!ALLOWED_KEYS.has(key) || seen.has(key)) return badSearchResponse();
          seen.add(key);
          rawParams[key] = value;
        }

        const parsed = decodeSearchParams(rawParams);
        if (Result.isFailure(parsed)) return badSearchResponse();

        const { limit, q: query, scope } = parsed.success;
        const cacheKey = JSON.stringify([scope, limit, query]);
        const bypassCache = isHttpCacheDisabled();

        try {
          const payload = await searchResponseCache.getOrFill(
            cacheKey,
            SEARCH_CACHE_TTL_MS,
            async () => {
              const data = await Effect.runPromise(
                searchSiteArchive({ limit, query, scope }),
                bypassCache ? { signal: request.signal } : undefined,
              );
              return createCachedPayload(JSON.stringify(data), {
                headers: {
                  "Cache-Control": SEARCH_CACHE_CONTROL,
                  "Content-Type": "application/json",
                },
              });
            },
            { bypassCache },
          );
          if (request.signal.aborted) return new Response(null, { status: 499 });
          if (!payload) return Response.json({ error: "暂时无法完成搜索。" }, { status: 500 });
          return buildCachedHttpResponse(request, payload);
        } catch (error) {
          if (request.signal.aborted) return new Response(null, { status: 499 });
          console.error("全站搜索失败", error);
          return Response.json({ error: "暂时无法完成搜索。" }, { status: 500 });
        }
      },
    },
  },
});

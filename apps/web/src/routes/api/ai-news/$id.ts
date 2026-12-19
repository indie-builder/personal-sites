import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { getAiNewsItem } from "@/lib/ai-news";
import { isValidContentId, NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import { PUBLIC_FEED_CACHE_CONTROL } from "@/lib/paginated-route";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const AI_NEWS_DETAIL_CACHE_TTL_MS = 120_000;
const aiNewsDetailCache = new HttpResponseCache(256);

export const Route = createFileRoute("/api/ai-news/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size > 0) {
          return Response.json(
            { error: "不支持的查询参数。" },
            { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
          );
        }
        if (!isValidContentId(params.id)) {
          return Response.json(
            { error: "未找到这条每日动态。" },
            { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 404 },
          );
        }
        const bypassCache = isHttpCacheDisabled();
        try {
          const payload = await aiNewsDetailCache.getOrFill(
            params.id,
            AI_NEWS_DETAIL_CACHE_TTL_MS,
            async () => {
              const item = await Effect.runPromise(
                getAiNewsItem(params.id),
                bypassCache ? { signal: request.signal } : undefined,
              );
              if (!item) return null;
              return createCachedPayload(JSON.stringify({ item }), {
                headers: {
                  "Cache-Control": PUBLIC_FEED_CACHE_CONTROL,
                  "Content-Type": "application/json",
                },
              });
            },
            { bypassCache },
          );
          if (!payload) {
            return Response.json(
              { error: "未找到这条每日动态。" },
              { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 404 },
            );
          }
          return buildCachedHttpResponse(request, payload);
        } catch (error) {
          console.error("读取每日动态详情失败", error);
          return Response.json({ error: "暂时无法读取这条每日动态。" }, { status: 500 });
        }
      },
    },
  },
});

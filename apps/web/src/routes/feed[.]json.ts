import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { siteProfile } from "../../../../config/site-profile.mjs";
import { getFeedItems } from "@/lib/discovery.server";
import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const FEED_JSON_CACHE_CONTROL = "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";
const FEED_CACHE_TTL_MS = 120_000;
const feedJsonCache = new HttpResponseCache(1);

export const Route = createFileRoute("/feed.json")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size > 0) {
          return new Response("invalid query parameters", {
            status: 400,
            headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL },
          });
        }
        const bypassCache = isHttpCacheDisabled();
        const payload = await feedJsonCache.getOrFill(
          "feed-json",
          FEED_CACHE_TTL_MS,
          async () => {
            const items = await Effect.runPromise(
              getFeedItems(),
              bypassCache ? { signal: request.signal } : undefined,
            );
            const feed = {
              authors: [{ name: siteProfile.name, url: SITE_URL }],
              description: "陈远持续更新的 Agent 工程动态、策展与开源关注。",
              feed_url: `${SITE_URL}/feed.json`,
              home_page_url: SITE_URL,
              items: items.map((item) => ({
                content_text: item.description,
                id: item.url,
                summary: item.description,
                title: item.title,
                url: item.url,
                ...(item.publishedAt ? { date_published: new Date(item.publishedAt).toISOString() } : {}),
              })),
              language: "zh-CN",
              title: SITE_NAME,
              version: "https://jsonfeed.org/version/1.1",
            };
            return createCachedPayload(JSON.stringify(feed), {
              headers: {
                "Cache-Control": FEED_JSON_CACHE_CONTROL,
                "Content-Type": "application/feed+json; charset=utf-8",
              },
            });
          },
          { bypassCache },
        );
        if (!payload) return new Response("unavailable", { status: 500 });
        return buildCachedHttpResponse(request, payload);
      },
    },
  },
});

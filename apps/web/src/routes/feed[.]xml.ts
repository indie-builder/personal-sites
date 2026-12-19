import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { getFeedItems } from "@/lib/discovery.server";
import { PUBLIC_FEED_CACHE_CONTROL } from "@/lib/paginated-route";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const NEGATIVE_CACHE_CONTROL = "public, s-maxage=60";
const FEED_CACHE_TTL_MS = 120_000;
const feedCache = new HttpResponseCache(1);

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export const Route = createFileRoute("/feed.xml")({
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
        const payload = await feedCache.getOrFill(
          "feed",
          FEED_CACHE_TTL_MS,
          async () => {
            const items = await Effect.runPromise(
              getFeedItems(),
              bypassCache ? { signal: request.signal } : undefined,
            );
            const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(SITE_NAME)}</title>
    <link>${escapeXml(SITE_URL)}</link>
    <description>陈远持续更新的 Agent 工程动态、策展与开源关注。</description>
    <language>zh-CN</language>
    <atom:link href="${escapeXml(`${SITE_URL}/feed.xml`)}" rel="self" type="application/rss+xml" />
${items
  .map(
    (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.url)}</link>
      <guid isPermaLink="true">${escapeXml(item.url)}</guid>
      <description>${escapeXml(item.description)}</description>
      ${item.publishedAt ? `<pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>` : ""}
    </item>`,
  )
  .join("\n")}
  </channel>
</rss>`;
            return createCachedPayload(xml, {
              headers: {
                "Cache-Control": PUBLIC_FEED_CACHE_CONTROL,
                "Content-Type": "application/rss+xml; charset=utf-8",
              },
            });
          },
          { bypassCache },
        );
        return buildCachedHttpResponse(request, payload!);
      },
    },
  },
});

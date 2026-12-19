import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { getSitemapRecords } from "@/lib/discovery.server";
import { PUBLIC_FEED_CACHE_CONTROL } from "@/lib/paginated-route";
import { SITE_URL } from "@/lib/site";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const staticPaths = ["", "/ai-news", "/curation", "/prompts", "/design", "/douyin", "/open-source"];
const NEGATIVE_CACHE_CONTROL = "public, s-maxage=60";
const SITEMAP_CACHE_TTL_MS = 120_000;
const sitemapCache = new HttpResponseCache(1);

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

// 原 Next app/sitemap.ts（revalidate = 300）的等价物：CDN 头沿用信息流的
// s-maxage=300 + SWR，条目结构保持 <urlset> 语义不变；进程内按 45 秒窗口复用预序列化字节与压缩体。
export const Route = createFileRoute("/sitemap.xml")({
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
        const payload = await sitemapCache.getOrFill(
          "sitemap",
          SITEMAP_CACHE_TTL_MS,
          async () => {
            const dynamic = await Effect.runPromise(
              getSitemapRecords(),
              bypassCache ? { signal: request.signal } : undefined,
            );
            const entries: Array<{ changeFrequency: string; lastModified?: string; priority: number; url: string }> = [
              ...staticPaths.map((path, index) => ({
                changeFrequency: path === "" ? "daily" : "hourly",
                priority: path === "" ? 1 : index <= 2 ? 0.9 : 0.7,
                url: `${SITE_URL}${path}`,
              })),
              ...dynamic.map((item) => ({
                changeFrequency: "weekly",
                ...(item.lastModified ? { lastModified: item.lastModified } : {}),
                priority: 0.6,
                url: item.url,
              })),
            ];
            const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    (entry) => `  <url>
    <loc>${escapeXml(entry.url)}</loc>
    ${entry.lastModified ? `<lastmod>${new Date(entry.lastModified).toISOString()}</lastmod>` : ""}
    <changefreq>${entry.changeFrequency}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`,
  )
  .join("\n")}
</urlset>`;
            return createCachedPayload(xml, {
              headers: {
                "Cache-Control": PUBLIC_FEED_CACHE_CONTROL,
                "Content-Type": "application/xml; charset=utf-8",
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

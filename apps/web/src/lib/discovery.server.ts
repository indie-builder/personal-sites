import { Effect, Schema } from "effect";
import { attempt } from "@site/effect";
import "@tanstack/react-start/server-only";

import { getAiNewsPage, getAiNewsSitemapEntries } from "@/lib/ai-news";
import { getPublicDatabase } from "@/lib/public-database";
import { SITE_URL } from "@/lib/site";

const decodeDatedId = Schema.decodeUnknownSync(
  Schema.Struct({ id: Schema.String, published_at: Schema.NullOr(Schema.String) }),
);
const decodeSlugRow = Schema.decodeUnknownSync(
  Schema.Struct({ published_at: Schema.String, slug: Schema.String }),
);
const decodeContentRow = Schema.decodeUnknownSync(
  Schema.Struct({ content_json: Schema.String, published_at: Schema.NullOr(Schema.String) }),
);

type SitemapRecord = { lastModified: string | null; url: string };
type FeedItem = { description: string; publishedAt: string | null; title: string; url: string };
type DiscoveryCache = {
  feedStatic?: FeedItem[];
  sitemapStatic?: SitemapRecord[];
};

const discoveryDatabaseCaches = new WeakMap<object, DiscoveryCache>();

function getDiscoveryCache(database: object): DiscoveryCache {
  let cache = discoveryDatabaseCaches.get(database);
  if (!cache) {
    cache = {};
    discoveryDatabaseCaches.set(database, cache);
  }
  return cache;
}

function readStaticSitemapRecords() {
  const database = getPublicDatabase();
  const cache = database.readonly ? getDiscoveryCache(database) : null;
  if (cache?.sitemapStatic) return cache.sitemapStatic;

  const curationRecords = database
    .prepare("SELECT id, published_at FROM curation_items ORDER BY published_at DESC")
    .all()
    .map((row) => decodeDatedId(row))
    .map((row) => ({ lastModified: row.published_at, url: `${SITE_URL}/curation/${encodeURIComponent(row.id)}` }));
  const openSourceRecords = database
    .prepare("SELECT slug, published_at FROM open_source_items ORDER BY published_at DESC")
    .all()
    .map((row) => decodeSlugRow(row))
    .map((row) => ({
      lastModified: row.published_at,
      url: `${SITE_URL}/open-source/${encodeURIComponent(row.slug)}`,
    }));
  const combined = [...curationRecords, ...openSourceRecords];
  if (cache) cache.sitemapStatic = combined;
  return combined;
}

function readStaticFeedItems() {
  const database = getPublicDatabase();
  const cache = database.readonly ? getDiscoveryCache(database) : null;
  if (cache?.feedStatic) return cache.feedStatic;

  const curationItems = database
    .prepare("SELECT content_json, published_at FROM curation_items ORDER BY published_at DESC LIMIT 50")
    .all()
    .map((row) => decodeContentRow(row))
    .map((row) => {
      const item = JSON.parse(row.content_json);
      return {
        description: String(item.summary ?? ""),
        publishedAt: row.published_at,
        title: String(item.title ?? ""),
        url: `${SITE_URL}/curation/${encodeURIComponent(String(item.id))}`,
      };
    });
  const openSourceItems = database
    .prepare("SELECT content_json, published_at FROM open_source_items ORDER BY published_at DESC LIMIT 25")
    .all()
    .map((row) => decodeContentRow(row))
    .map((row) => {
      const item = JSON.parse(row.content_json);
      return {
        description: String(item.sourceSummary ?? ""),
        publishedAt: row.published_at,
        title: String(item.repository ?? ""),
        url: `${SITE_URL}/open-source/${encodeURIComponent(String(item.slug))}`,
      };
    });
  const combined = [...curationItems, ...openSourceItems].filter((item) => item.title && item.url);
  if (cache) cache.feedStatic = combined;
  return combined;
}

export function getSitemapRecords() {
  return Effect.gen(function* () {
    const staticRecords = yield* attempt("discovery.sitemap.sqlite", readStaticSitemapRecords);
    const aiNews = (yield* getAiNewsSitemapEntries(2500)).map((item) => ({
      lastModified: item.publishedAt,
      url: `${SITE_URL}/ai-news/${encodeURIComponent(item.id)}`,
    }));
    return [...aiNews, ...staticRecords];
  });
}

export function getFeedItems(limit = 100) {
  return Effect.gen(function* () {
    const staticItems = yield* attempt("discovery.feed.sqlite", readStaticFeedItems);
    const aiNews = (yield* getAiNewsPage(0, 50)).items
      .filter((item) => item.title && item.id)
      .map((item) => ({
        description: item.summary,
        publishedAt: item.publishedAt,
        title: item.title,
        url: `${SITE_URL}/ai-news/${encodeURIComponent(item.id)}`,
      }));
    return [...aiNews, ...staticItems]
      .sort((left, right) => (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""))
      .slice(0, limit);
  });
}

import { Effect, Schema } from "effect";
import { attempt, io } from "@site/effect";
import "@tanstack/react-start/server-only";

import { AI_NEWS_PAGE_SIZE, aiNewsItemContentSchema, aiNewsListRowSchema } from "@/lib/ai-news-types";
import type { AiNewsListItem } from "@/lib/ai-news-types";
import { getAiNewsArchive } from "@/lib/ai-news-archive.server";
import { AI_NEWS_MAX_OFFSET, isValidContentId } from "@/lib/page-cache";
import { getPublicSupabaseClient } from "@/lib/supabase.server";
import {
  archiveMetadata,
  compareNews,
  readArchivedItem,
  readArchivedPage,
  readPublicRows,
  searchArchivedItems,
} from "@site/public-data/ai-news/archive.mjs";

const AI_NEWS_INTERNAL_MAX_LIMIT = 2_500;
const LIVE_CACHE_TTL_MS = 45_000;
const MISSING_ITEM_TTL_MS = 60_000;
const MAX_MISSING_ITEM_CACHE_SIZE = 500;

type ArchiveMetadataValue = ReturnType<typeof archiveMetadata>;
type ArchiveCache = {
  changedIds?: { expiresAt: number; value: string[] };
  liveList?: { expiresAt: number; value: AiNewsListItem[] };
  metadata?: { value: ArchiveMetadataValue };
  missingItems: Map<string, number>;
};

let aiNewsArchiveCaches = new WeakMap<object, ArchiveCache>();

export function resetAiNewsCacheForTests() {
  aiNewsArchiveCaches = new WeakMap();
}

function getArchiveCache(archive: object): ArchiveCache {
  let cache = aiNewsArchiveCaches.get(archive);
  if (!cache) {
    cache = { missingItems: new Map() };
    aiNewsArchiveCaches.set(archive, cache);
  }
  return cache;
}

function readCachedArchiveMetadata(archive: ReturnType<typeof getAiNewsArchive>) {
  const cache = getArchiveCache(archive);
  if (cache.metadata) return cache.metadata.value;
  const value = archiveMetadata(archive);
  cache.metadata = { value };
  return value;
}

function hasCachedMissingItem(cache: ArchiveCache, id: string, now: number) {
  const expiresAt = cache.missingItems.get(id);
  if (expiresAt === undefined) return false;
  if (expiresAt > now) return true;
  cache.missingItems.delete(id);
  return false;
}

function recordMissingItem(cache: ArchiveCache, id: string, now: number) {
  cache.missingItems.delete(id);
  cache.missingItems.set(id, now + MISSING_ITEM_TTL_MS);
  if (cache.missingItems.size > MAX_MISSING_ITEM_CACHE_SIZE) {
    const oldestKey = cache.missingItems.keys().next().value;
    if (oldestKey !== undefined) cache.missingItems.delete(oldestKey);
  }
}

function getPublicAiNewsClient() {
  return getPublicSupabaseClient("每日动态增量需要 Supabase 公开投影。");
}

const aiNewsRowSchema = Schema.Struct({ content: aiNewsItemContentSchema, selected: Schema.Boolean });
const listSelect =
  "category:content->>category,id,publishedAt:content->>publishedAt,selected,sourceName:content->>sourceName,summary:content->>summary,title:content->>title";

// Read changes since this deployment's snapshot, including late arrivals and corrections to old items.
// ponytail: merge the small live window in memory; use a server-side cursor if its volume becomes large.
function readLiveList() {
  return Effect.gen(function* () {
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const cache = getArchiveCache(archive);
    const now = Date.now();
    if (cache.liveList && cache.liveList.expiresAt > now) return cache.liveList.value;

    const client = yield* attempt("ai-news.client", getPublicAiNewsClient);
    const metadata = yield* attempt("ai-news.metadata", () => readCachedArchiveMetadata(archive));
    const rows = yield* readPublicRows(client, { select: listSelect, changedSince: metadata });
    const decoded = yield* Schema.decodeUnknownEffect(Schema.Array(aiNewsListRowSchema).pipe(Schema.mutable))(rows);
    const expiresAt = now + LIVE_CACHE_TTL_MS;
    cache.liveList = { expiresAt, value: decoded };
    cache.changedIds = { expiresAt, value: decoded.map((item) => item.id) };
    return decoded;
  });
}

function readChangedIds(
  archive: ReturnType<typeof getAiNewsArchive>,
  client: ReturnType<typeof getPublicAiNewsClient>,
) {
  return Effect.gen(function* () {
    const cache = getArchiveCache(archive);
    const now = Date.now();
    if (cache.liveList && cache.liveList.expiresAt > now) return cache.liveList.value.map((item) => item.id);
    if (cache.changedIds && cache.changedIds.expiresAt > now) return cache.changedIds.value;

    const metadata = yield* attempt("ai-news.metadata", () => readCachedArchiveMetadata(archive));
    const changedRows = yield* readPublicRows(client, { select: "id", changedSince: metadata });
    const ids = (yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    )(changedRows)).map((row) => row.id);
    cache.changedIds = { expiresAt: now + LIVE_CACHE_TTL_MS, value: ids };
    return ids;
  });
}

export function getAiNewsPage(offset = 0, limit = AI_NEWS_PAGE_SIZE) {
  if (
    !Number.isSafeInteger(offset)
    || offset < 0
    || offset > AI_NEWS_MAX_OFFSET
    || !Number.isSafeInteger(limit)
    || limit < 1
    || limit > AI_NEWS_INTERNAL_MAX_LIMIT
  ) {
    return Effect.fail(new Error("分页参数无效。"));
  }
  return Effect.gen(function* () {
    const live = yield* readLiveList();
    // At most live.length rows can precede an archived row; skip the guaranteed prefix in SQLite.
    const archiveOffset = Math.max(0, offset - live.length);
    const archived = yield* attempt("ai-news.page", () =>
      readArchivedPage(
        getAiNewsArchive(),
        live.length + limit + 1,
        live.map((item) => item.id),
        archiveOffset,
      ),
    );
    const start = offset - archiveOffset;
    const items = [...live, ...archived].sort(compareNews).slice(start, start + limit + 1);
    return {
      hasMore: items.length > limit,
      items: yield* Schema.decodeUnknownEffect(Schema.Array(aiNewsListRowSchema).pipe(Schema.mutable))(items.slice(0, limit)),
    };
  });
}

export function getAiNewsItem(id: string) {
  if (!isValidContentId(id)) return Effect.succeed(null);
  return Effect.gen(function* () {
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const cache = getArchiveCache(archive);
    const now = Date.now();
    if (hasCachedMissingItem(cache, id, now)) return null;

    const archived = yield* attempt("ai-news.item", () => readArchivedItem(archive, id));
    const metadata = yield* attempt("ai-news.metadata", () => readCachedArchiveMetadata(archive));
    const client = yield* attempt("ai-news.client", getPublicAiNewsClient);
    let query = client.from("ai_news_public_items").select("content,selected").eq("id", id);
    if (archived && metadata) query = query.gte("synced_at", metadata.capturedAt);
    const { data, error } = yield* io("ai-news.detail", (signal) => query.abortSignal(signal).maybeSingle());
    if (error) return yield* Effect.fail(new Error(`读取 Supabase 每日动态详情失败：${error.message}`));
    if (!data) {
      if (!archived) recordMissingItem(cache, id, now);
      return archived;
    }
    const row = yield* Schema.decodeUnknownEffect(aiNewsRowSchema)(data);
    return { ...row.content, selected: row.selected };
  });
}

const aiNewsSearchRowSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  reason: Schema.String,
  published_at: Schema.NullOr(Schema.String),
  score: Schema.Number.check(Schema.isFinite()),
});

export function searchAiNewsDocuments(query: string, limit = 6) {
  return Effect.gen(function* () {
    if (!query.trim()) return [];
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const client = yield* attempt("ai-news.client", getPublicAiNewsClient);
    const [changedIds, { data, error }] = yield* Effect.all(
      [
        readChangedIds(archive, client),
        io("ai-news.search", () => client.rpc("search_ai_news_public_items", { p_query: query, p_limit: limit })),
      ],
      { concurrency: 2 },
    );
    if (error) return yield* Effect.fail(new Error(`检索 Supabase 每日动态失败：${error.message}`));
    const archived = yield* attempt("ai-news.searchArchive", () =>
      searchArchivedItems(archive, query, limit, changedIds),
    );
    const live = (yield* Schema.decodeUnknownEffect(Schema.Array(aiNewsSearchRowSchema).pipe(Schema.mutable))(data)).map(
      (row) => ({ ...row, publishedAt: row.published_at }),
    );
    // Both sources use the same literal occurrence score. Remote versions supersede matching archive ids.
    const merged = new Map([...archived, ...live].map((item) => [item.id, item]));
    return [...merged.values()]
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || compareNews(a, b))
      .slice(0, limit)
      .map((item) => ({
        content: [item.summary, item.reason].filter(Boolean).join("\n\n"),
        id: `ai-news:${item.id}`,
        publishedAt: item.publishedAt,
        score: item.score,
        sourceId: item.id,
        sourceUrl: `/ai-news/${encodeURIComponent(item.id)}`,
        title: item.title,
      }));
  });
}

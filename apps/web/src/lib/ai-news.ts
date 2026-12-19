import { Deferred, Effect, Schema } from "effect";
import { attempt, io } from "@site/effect";
import "@tanstack/react-start/server-only";

import { aiNewsItemContentSchema, aiNewsListRowSchema } from "@/lib/ai-news-schema";
import { AI_NEWS_PAGE_SIZE } from "@/lib/ai-news-types";
import type { AiNewsItem, AiNewsListItem } from "@/lib/ai-news-types";
import { getAiNewsArchive } from "@/lib/ai-news-archive.server";
import { AI_NEWS_MAX_OFFSET, isValidContentId } from "@/lib/page-cache";
import { getPublicSupabaseClient } from "@/lib/supabase.server";
import {
  archiveMetadata,
  compareNews,
  readArchivedItem,
  readArchivedPage,
  readArchivedSitemapRows,
  readPublicRows,
  searchArchivedItems,
} from "@site/public-data/ai-news/archive.mjs";

const AI_NEWS_INTERNAL_MAX_LIMIT = 2_500;
const LIVE_CACHE_TTL_MS = 120_000;
const MISSING_ITEM_TTL_MS = 60_000;
const MAX_MISSING_ITEM_CACHE_SIZE = 500;
const MAX_ITEM_DETAIL_CACHE_SIZE = 500;

type ArchiveMetadataValue = ReturnType<typeof archiveMetadata>;
type ChangedIdsEntry = { expiresAt: number; set: Set<string>; value: string[] };
type ArchiveCache = {
  changedIds?: ChangedIdsEntry;
  changedIdsInFlight?: Deferred.Deferred<ChangedIdsEntry, Error>;
  itemDetails: Map<string, { expiresAt: number; value: AiNewsItem }>;
  liveList?: { expiresAt: number; value: AiNewsListItem[] };
  liveListInFlight?: Deferred.Deferred<AiNewsListItem[], Error>;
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
    cache = { itemDetails: new Map(), missingItems: new Map() };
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

function readCachedItemDetail(cache: ArchiveCache, id: string, now: number) {
  const entry = cache.itemDetails.get(id);
  if (!entry) return undefined;
  if (entry.expiresAt > now) return entry.value;
  cache.itemDetails.delete(id);
  return undefined;
}

function recordItemDetail(cache: ArchiveCache, id: string, value: AiNewsItem, now: number) {
  cache.itemDetails.delete(id);
  cache.itemDetails.set(id, { expiresAt: now + LIVE_CACHE_TTL_MS, value });
  if (cache.itemDetails.size > MAX_ITEM_DETAIL_CACHE_SIZE) {
    const oldestKey = cache.itemDetails.keys().next().value;
    if (oldestKey !== undefined) cache.itemDetails.delete(oldestKey);
  }
}

function getPublicAiNewsClient() {
  return getPublicSupabaseClient("每日动态增量需要 Supabase 公开投影。");
}

const aiNewsRowSchema = Schema.Struct({ content: aiNewsItemContentSchema, selected: Schema.Boolean });
const decodeAiNewsRow = Schema.decodeUnknownEffect(aiNewsRowSchema);
const decodeAiNewsList = Schema.decodeUnknownEffect(Schema.Array(aiNewsListRowSchema).pipe(Schema.mutable));
const decodeAiNewsListRow = Schema.decodeUnknownEffect(aiNewsListRowSchema);
const decodeChangedIdRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
);
const listSelect =
  "category:content->>category,id,publishedAt:content->>publishedAt,selected,sourceName:content->>sourceName,summary:content->>summary,title:content->>title";

function singleFlight<A, E>(
  getSlot: () => Deferred.Deferred<A, E> | undefined,
  setSlot: (deferred: Deferred.Deferred<A, E> | undefined) => void,
  load: Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() => {
      const existing = getSlot();
      if (existing) return restore(Deferred.await(existing));
      const deferred = Deferred.makeUnsafe<A, E>();
      setSlot(deferred);
      return Effect.forkDetach(
        load.pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (getSlot() === deferred) setSlot(undefined);
              Deferred.doneUnsafe(deferred, exit);
            }),
          ),
        ),
        { startImmediately: true, uninterruptible: false },
      ).pipe(Effect.flatMap(() => restore(Deferred.await(deferred))));
    }),
  );
}

// Read changes since this deployment's snapshot, including late arrivals and corrections to old items.
// ponytail: merge the small live window in memory; use a server-side cursor if its volume becomes large.
function readLiveList() {
  return Effect.gen(function* () {
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const cache = getArchiveCache(archive);
    const now = Date.now();
    if (cache.liveList && cache.liveList.expiresAt > now) return cache.liveList.value;

    return yield* singleFlight(
      () => cache.liveListInFlight,
      (deferred) => {
        cache.liveListInFlight = deferred;
      },
      Effect.gen(function* () {
        const client = yield* attempt("ai-news.client", getPublicAiNewsClient);
        const metadata = yield* attempt("ai-news.metadata", () => readCachedArchiveMetadata(archive));
        const rows = yield* readPublicRows(client, { select: listSelect, changedSince: metadata });
        const decoded = yield* decodeAiNewsList(rows);
        const expiresAt = Date.now() + LIVE_CACHE_TTL_MS;
        const ids = decoded.map((item) => item.id);
        cache.liveList = { expiresAt, value: decoded };
        cache.changedIds = { expiresAt, set: new Set(ids), value: ids };
        return decoded;
      }),
    );
  });
}

function readChangedIdsEntry(
  archive: ReturnType<typeof getAiNewsArchive>,
  client: ReturnType<typeof getPublicAiNewsClient>,
): Effect.Effect<ChangedIdsEntry, Error> {
  return Effect.gen(function* () {
    const cache = getArchiveCache(archive);
    const now = Date.now();
    if (cache.changedIds && cache.changedIds.expiresAt > now) return cache.changedIds;
    if (cache.liveList && cache.liveList.expiresAt > now) {
      const ids = cache.liveList.value.map((item) => item.id);
      const entry: ChangedIdsEntry = { expiresAt: cache.liveList.expiresAt, set: new Set(ids), value: ids };
      cache.changedIds = entry;
      return entry;
    }
    if (cache.liveListInFlight) {
      const live = yield* Deferred.await(cache.liveListInFlight);
      if (cache.changedIds && cache.changedIds.expiresAt > Date.now()) return cache.changedIds;
      const ids = live.map((item) => item.id);
      return { expiresAt: Date.now() + LIVE_CACHE_TTL_MS, set: new Set(ids), value: ids };
    }

    return yield* singleFlight(
      () => cache.changedIdsInFlight,
      (deferred) => {
        cache.changedIdsInFlight = deferred;
      },
      Effect.gen(function* () {
        const metadata = yield* attempt("ai-news.metadata", () => readCachedArchiveMetadata(archive));
        const changedRows = yield* readPublicRows(client, { select: "id", changedSince: metadata });
        const ids = (yield* decodeChangedIdRows(changedRows)).map((row) => row.id);
        const entry: ChangedIdsEntry = { expiresAt: Date.now() + LIVE_CACHE_TTL_MS, set: new Set(ids), value: ids };
        cache.changedIds = entry;
        return entry;
      }),
    );
  });
}

function readChangedIds(
  archive: ReturnType<typeof getAiNewsArchive>,
  client: ReturnType<typeof getPublicAiNewsClient>,
) {
  return readChangedIdsEntry(archive, client).pipe(Effect.map((entry) => entry.value));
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
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const cache = getArchiveCache(archive);
    const liveIds = cache.changedIds?.value ?? live.map((item) => item.id);
    const liveIdSet = cache.changedIds?.set ?? new Set(liveIds);
    // At most live.length rows can precede an archived row; skip the guaranteed prefix in SQLite.
    const archiveOffset = Math.max(0, offset - live.length);
    const archived = yield* attempt("ai-news.page", () =>
      readArchivedPage(
        archive,
        live.length + limit + 1,
        liveIds,
        archiveOffset,
      ),
    );
    const start = offset - archiveOffset;
    const merged = [...live, ...archived].sort(compareNews);
    const pageSlice = merged.slice(start, start + limit + 1);
    const hasMore = pageSlice.length > limit;
    const items: AiNewsListItem[] = [];
    const visibleCount = Math.min(limit, pageSlice.length);
    for (let i = 0; i < visibleCount; i += 1) {
      const item = pageSlice[i]!;
      if (liveIdSet.has(item.id)) {
        items.push(item);
      } else {
        items.push(yield* decodeAiNewsListRow(item));
      }
    }
    return { hasMore, items };
  });
}

export function getAiNewsSitemapEntries(limit = AI_NEWS_INTERNAL_MAX_LIMIT) {
  return Effect.gen(function* () {
    const live = yield* readLiveList();
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const cache = getArchiveCache(archive);
    const liveIds = cache.changedIds?.value ?? live.map((item) => item.id);
    const archived = yield* attempt("ai-news.sitemap", () =>
      readArchivedSitemapRows(archive, limit, liveIds),
    );
    return [
      ...live.map((item) => ({ id: item.id, publishedAt: item.publishedAt })),
      ...archived,
    ]
      .sort(compareNews)
      .slice(0, limit);
  });
}

export function getAiNewsItem(id: string) {
  if (!isValidContentId(id)) return Effect.succeed(null);
  return Effect.gen(function* () {
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const cache = getArchiveCache(archive);
    const now = Date.now();
    if (hasCachedMissingItem(cache, id, now)) return null;
    const cachedDetail = readCachedItemDetail(cache, id, now);
    if (cachedDetail) return cachedDetail;

    const archived = yield* attempt("ai-news.item", () => readArchivedItem(archive, id));
    const metadata = yield* attempt("ai-news.metadata", () => readCachedArchiveMetadata(archive));
    const client = yield* attempt("ai-news.client", getPublicAiNewsClient);

    // For archived items, if changedIds confirms no remote write since archive capture, skip Supabase.
    if (archived && metadata) {
      const changed = yield* readChangedIdsEntry(archive, client);
      if (!changed.set.has(id)) return archived;
    }

    let query = client.from("ai_news_public_items").select("content,selected").eq("id", id);
    if (archived && metadata) query = query.gte("synced_at", metadata.capturedAt);
    const { data, error } = yield* io("ai-news.detail", (signal) => query.abortSignal(signal).maybeSingle());
    if (error) return yield* Effect.fail(new Error(`读取 Supabase 每日动态详情失败：${error.message}`));
    if (!data) {
      if (!archived) recordMissingItem(cache, id, now);
      return archived;
    }
    const row = yield* decodeAiNewsRow(data);
    const resolved: AiNewsItem = { ...row.content, selected: row.selected };
    recordItemDetail(cache, id, resolved, Date.now());
    return resolved;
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
const decodeAiNewsSearchRows = Schema.decodeUnknownEffect(
  Schema.Array(aiNewsSearchRowSchema).pipe(Schema.mutable),
);

export function searchAiNewsDocuments(query: string, limit = 6) {
  return Effect.gen(function* () {
    if (!query.trim()) return [];
    const archive = yield* attempt("ai-news.archive", getAiNewsArchive);
    const client = yield* attempt("ai-news.client", getPublicAiNewsClient);
    const [changedIds, { data, error }] = yield* Effect.all(
      [
        readChangedIds(archive, client),
        io("ai-news.search", (signal) => {
          const request = client.rpc("search_ai_news_public_items", { p_query: query, p_limit: limit });
          return typeof request.abortSignal === "function" ? request.abortSignal(signal) : request;
        }),
      ],
      { concurrency: 2 },
    );
    if (error) return yield* Effect.fail(new Error(`检索 Supabase 每日动态失败：${error.message}`));
    const archived = yield* attempt("ai-news.searchArchive", () =>
      searchArchivedItems(archive, query, limit, changedIds),
    );
    const live = (yield* decodeAiNewsSearchRows(data)).map(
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

import { Effect } from "effect";
import { attempt } from "@site/effect";
import "@tanstack/react-start/server-only";

import type Database from "better-sqlite3";
import { Schema } from "effect";

import { openSourceEntrySchema } from "@/lib/open-source-schema";
import { OPEN_SOURCE_PAGE_SIZE, toOpenSourceListEntry } from "@/lib/open-source-types";
import type { OpenSourceEntry, OpenSourceListEntry } from "@/lib/open-source-types";
import { contentJsonRowSchema, getPublicDatabase } from "@/lib/public-database";

const LIST_SQL = "SELECT content_json FROM open_source_items ORDER BY display_rank ASC, published_at DESC";
const DETAIL_SQL = "SELECT content_json FROM open_source_items WHERE slug = ?";

const decodeContentJsonRow = Schema.decodeUnknownSync(contentJsonRowSchema);
const decodeOpenSourceEntry = Schema.decodeUnknownSync(openSourceEntrySchema);

type OpenSourceCache = {
  details: Map<string, OpenSourceEntry>;
  detailStatement?: Database.Statement;
  list?: OpenSourceListEntry[];
  listStatement?: Database.Statement;
};

const openSourceCaches = new WeakMap<object, OpenSourceCache>();

function getOpenSourceCache(database: object): OpenSourceCache {
  let cache = openSourceCaches.get(database);
  if (!cache) {
    cache = { details: new Map() };
    openSourceCaches.set(database, cache);
  }
  return cache;
}

function parseEntry(contentJson: string): OpenSourceEntry {
  return decodeOpenSourceEntry(JSON.parse(contentJson));
}

export function getOpenSourceListEntries() {
  return attempt("getOpenSourceListEntries", () => {
    const database = getPublicDatabase();
    const cache = getOpenSourceCache(database);
    if (database.readonly && cache.list) {
      return [...cache.list];
    }
    const statement = cache.listStatement ?? (cache.listStatement = database.prepare(LIST_SQL));
    const entries = statement
      .all()
      .map((row) => decodeContentJsonRow(row))
      .map((row) => toOpenSourceListEntry(parseEntry(row.content_json)));
    if (database.readonly) {
      cache.list = entries;
    }
    return [...entries];
  });
}

// /api/open-source 的分页读取：策展集合小（当前 10 条），直接整表切片，
// 响应契约与其余信息流接口一致（{ hasMore, items }）。
export function getOpenSourcePage(offset = 0, limit = OPEN_SOURCE_PAGE_SIZE) {
  return Effect.gen(function* () {
    const entries = yield* getOpenSourceListEntries();
    return {
      hasMore: offset + limit < entries.length,
      items: entries.slice(offset, offset + limit),
    };
  });
}

export function getOpenSourceEntry(slug: string) {
  return attempt("open-source.detail", () => {
    if (!/^[\w-]+$/u.test(slug)) return null;
    const database = getPublicDatabase();
    const cache = getOpenSourceCache(database);
    if (database.readonly) {
      const cached = cache.details.get(slug);
      if (cached) return cached;
    }
    const statement = cache.detailStatement ?? (cache.detailStatement = database.prepare(DETAIL_SQL));
    const row = statement.get(slug);
    const entry = row ? parseEntry(decodeContentJsonRow(row).content_json) : null;
    if (database.readonly && entry !== null) {
      cache.details.set(slug, entry);
    }
    return entry;
  });
}

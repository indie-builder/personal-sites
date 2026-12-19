import { DateTimeString } from "@site/effect/schema";
import "@tanstack/react-start/server-only";

import type Database from "better-sqlite3";
import { statSync } from "node:fs";
import { Schema } from "effect";

import { getPublicDatabase } from "@/lib/public-database";
import { resolveLocalDataFile } from "@/lib/bundled-file";
import type { AskDocumentScope, AskSource } from "@/lib/ask-types";

/** 统计已归一为小写的文本中，needle 不重叠的出现次数。 */
function occurrences(text: string, needle: string) {
  let count = 0;
  let start = 0;
  while (true) {
    const index = text.indexOf(needle, start);
    if (index < 0) return count;
    count += 1;
    start = index + needle.length;
  }
}

const STAT_CHECK_INTERVAL_MS = 1_000;
const LOCAL_ASK_FTS_SQL = `SELECT documents.id, bm25(ask_documents_fts, 6.0, 1.0) AS rank
        FROM ask_documents_fts
        JOIN ask_documents AS documents ON documents.rowid = ask_documents_fts.rowid
        WHERE ask_documents_fts MATCH ? AND documents.source_scope = ?
        ORDER BY rank
        LIMIT ?`;

const localSearchRowSchema = Schema.Struct({
  content: Schema.String.check(Schema.isMinLength(1)),
  id: Schema.String.check(Schema.isMinLength(1)),
  published_at: Schema.NullOr(DateTimeString),
  search_text: Schema.String.check(Schema.isMinLength(1)),
  section: Schema.NullOr(Schema.String),
  source_id: Schema.String.check(Schema.isMinLength(1)),
  source_scope: Schema.Literals(["daily", "open-source", "profile"]),
  source_url: Schema.String.check(Schema.isMinLength(1)),
  title: Schema.String.check(Schema.isMinLength(1)),
});
const localSearchFtsRowSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  rank: Schema.Number.check(Schema.isFinite()),
});

const decodeLocalSearchRow = Schema.decodeUnknownSync(localSearchRowSchema);
const decodeLocalSearchFtsRow = Schema.decodeUnknownSync(localSearchFtsRowSchema);

type LocalAskDocument = Omit<AskSource, "scope"> & {
  score: number;
  scope: Exclude<AskDocumentScope, "ai-news">;
};

/** The daily corpus is small and ships with the deployment, so an in-process scorer avoids a second remote X index. */

type DailySearchCorpusEntry = Omit<LocalAskDocument, "score"> & {
  lowercaseContent: string;
  lowercaseSearchText: string;
  lowercaseTitle: string;
};

type ScopePartition = {
  byId: Map<string, DailySearchCorpusEntry>;
  entries: DailySearchCorpusEntry[];
};

type DailySearchCorpusCache = {
  byScope: Record<LocalAskDocument["scope"], ScopePartition>;
  ftsStatement: Database.Statement | null;
  lastCheckedAt: number;
  mtimeMs: number;
};

function prepareFtsStatement(database: Database.Database): Database.Statement | null {
  try {
    return database.prepare(LOCAL_ASK_FTS_SQL);
  } catch {
    return null;
  }
}

// 语料随部署冻结（curation.sqlite 打包进产物）：按数据库实例与文件 mtime 做缓存，
// 字节模式（函数运行时）没有文件，用常量 0 等价表达「每进程一份」。按 scope 预分桶并建
// id 索引，小写文本与 FTS 语句只预处理一次，避免单次提问内重复 stat / filter / 建 Map。
const dailySearchCorpusCaches = new WeakMap<object, DailySearchCorpusCache>();

function getDailySearchCorpus(): DailySearchCorpusCache {
  const database = getPublicDatabase();
  const cached = dailySearchCorpusCaches.get(database);
  const now = Date.now();
  if (cached && now - cached.lastCheckedAt < STAT_CHECK_INTERVAL_MS) {
    return cached;
  }

  const localFile = resolveLocalDataFile("curation.sqlite");
  const mtimeMs = localFile ? statSync(localFile).mtimeMs : 0;
  if (cached && cached.mtimeMs === mtimeMs) {
    cached.lastCheckedAt = now;
    return cached;
  }

  const byScope: Record<LocalAskDocument["scope"], ScopePartition> = {
    daily: { byId: new Map(), entries: [] },
    "open-source": { byId: new Map(), entries: [] },
    profile: { byId: new Map(), entries: [] },
  };
  const rows = database
    .prepare(
      "SELECT id, source_scope, published_at, title, section, content, search_text, source_id, source_url FROM ask_documents",
    )
    .all();
  for (const rawRow of rows) {
    const row = decodeLocalSearchRow(rawRow);
    const entry: DailySearchCorpusEntry = {
      content: row.content,
      id: row.id,
      lowercaseContent: row.content.toLocaleLowerCase("en-US"),
      lowercaseSearchText: row.search_text.toLocaleLowerCase("en-US"),
      lowercaseTitle: row.title.toLocaleLowerCase("en-US"),
      publishedAt: row.published_at,
      scope: row.source_scope,
      section: row.section,
      sourceId: row.source_id,
      sourceUrl: row.source_url,
      title: row.title,
    };
    const partition = byScope[entry.scope];
    partition.entries.push(entry);
    partition.byId.set(entry.id, entry);
  }
  const nextCache: DailySearchCorpusCache = {
    byScope,
    ftsStatement: cached !== undefined ? cached.ftsStatement : prepareFtsStatement(database),
    lastCheckedAt: now,
    mtimeMs,
  };
  dailySearchCorpusCaches.set(database, nextCache);
  return nextCache;
}

function searchLocalAskFts(
  statement: Database.Statement | null,
  query: string,
  scope: LocalAskDocument["scope"],
  limit: number,
) {
  if (!statement || Array.from(query).length < 3) return [];
  try {
    return statement
      .all(`"${query.replaceAll('"', '""')}"`, scope, limit)
      .map((row) => decodeLocalSearchFtsRow(row));
  } catch {
    return [];
  }
}

function toAskDocument(entry: DailySearchCorpusEntry, score: number): LocalAskDocument {
  const { lowercaseContent: _content, lowercaseSearchText: _searchText, lowercaseTitle: _title, ...document } = entry;
  return { ...document, score };
}

export function searchLocalAskDocuments(
  query: string,
  scope: LocalAskDocument["scope"],
  limit = 6,
): LocalAskDocument[] {
  const needle = query.trim().toLocaleLowerCase("en-US");
  if (!needle) return [];

  const corpusCache = getDailySearchCorpus();
  const { byId, entries } = corpusCache.byScope[scope];
  const ftsRows = searchLocalAskFts(corpusCache.ftsStatement, needle, scope, limit * 4);
  if (ftsRows.length > 0) {
    return ftsRows
      .flatMap((row, index) => {
        const entry = byId.get(String(row.id));
        if (!entry) return [];
        return [
          toAskDocument(
            entry,
            4 / (index + 1) +
              occurrences(entry.lowercaseTitle, needle) * 8 +
              occurrences(entry.lowercaseSearchText, needle) * 2,
          ),
        ];
      })
      .slice(0, limit);
  }

  const hits: LocalAskDocument[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const score =
      occurrences(entry.lowercaseTitle, needle) * 8 +
      occurrences(entry.lowercaseSearchText, needle) * 2 +
      occurrences(entry.lowercaseContent, needle);
    if (score > 0) hits.push(toAskDocument(entry, score));
  }
  return hits
    .sort((left, right) => right.score - left.score || (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""))
    .slice(0, limit);
}

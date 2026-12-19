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
const MIN_IDF_COVERAGE = 0.5;
const zhWordSegmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
const SEARCH_STOPWORDS = new Set([
  "的", "了", "是", "在", "和", "与", "及", "或", "有", "也", "都", "就", "而", "把", "被",
  "对", "从", "到", "以", "为", "这", "那", "我", "你", "他", "她", "它", "们", "很", "更",
  "最", "不", "没", "吗", "呢", "吧", "啊", "个", "只",
  "一下", "什么", "关于", "如何", "怎么", "怎样", "有哪些", "给我", "请问", "那个", "哪些",
  "知道", "需要", "麻烦", "帮我",
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "of", "to", "in", "on",
  "at", "by", "for", "with", "about", "from", "as", "or", "and", "not", "it", "its", "this",
  "that", "these", "those", "how", "what", "which", "who", "when", "where", "why", "do", "does",
  "did", "can", "could", "should", "would", "my", "your", "our", "their",
]);

function tokenizeSearchText(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const segment of zhWordSegmenter.segment(text)) {
    if (!segment.isWordLike || SEARCH_STOPWORDS.has(segment.segment)) continue;
    tokens.add(segment.segment);
  }
  return tokens;
}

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
  titleTokens: Set<string>;
  tokens: Set<string>;
};

type ScopePartition = {
  byId: Map<string, DailySearchCorpusEntry>;
  entries: DailySearchCorpusEntry[];
  idf: Map<string, number>;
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
    daily: { byId: new Map(), entries: [], idf: new Map() },
    "open-source": { byId: new Map(), entries: [], idf: new Map() },
    profile: { byId: new Map(), entries: [], idf: new Map() },
  };
  const rows = database
    .prepare(
      "SELECT id, source_scope, published_at, title, section, content, search_text, source_id, source_url FROM ask_documents",
    )
    .all();
  for (const rawRow of rows) {
    const row = decodeLocalSearchRow(rawRow);
    const lowercaseTitle = row.title.toLocaleLowerCase("en-US");
    const lowercaseSearchText = row.search_text.toLocaleLowerCase("en-US");
    const titleTokens = tokenizeSearchText(lowercaseTitle);
    const tokens = new Set(titleTokens);
    // profile 等记录的 title/section 未必冗余写入 search_text，补并保证分词集合完整。
    if (row.section) {
      for (const token of tokenizeSearchText(row.section.toLocaleLowerCase("en-US"))) tokens.add(token);
    }
    for (const token of tokenizeSearchText(lowercaseSearchText)) tokens.add(token);
    const entry: DailySearchCorpusEntry = {
      content: row.content,
      id: row.id,
      lowercaseContent: row.content.toLocaleLowerCase("en-US"),
      lowercaseSearchText,
      lowercaseTitle,
      publishedAt: row.published_at,
      scope: row.source_scope,
      section: row.section,
      sourceId: row.source_id,
      sourceUrl: row.source_url,
      title: row.title,
      titleTokens,
      tokens,
    };
    const partition = byScope[entry.scope];
    partition.entries.push(entry);
    partition.byId.set(entry.id, entry);
  }
  for (const partition of Object.values(byScope)) {
    const docFreq = new Map<string, number>();
    for (const entry of partition.entries) {
      for (const token of entry.tokens) {
        docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
      }
    }
    const totalDocs = partition.entries.length;
    for (const [token, df] of docFreq) {
      partition.idf.set(token, Math.log((totalDocs + 1) / (df + 1)) + 1);
    }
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
  const {
    lowercaseContent: _content,
    lowercaseSearchText: _searchText,
    lowercaseTitle: _title,
    titleTokens: _titleTokens,
    tokens: _tokens,
    ...document
  } = entry;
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
  const { byId, entries, idf } = corpusCache.byScope[scope];
  const ftsRows = searchLocalAskFts(corpusCache.ftsStatement, needle, scope, limit * 4);
  let exactHits: LocalAskDocument[];
  if (ftsRows.length > 0) {
    exactHits = ftsRows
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
  } else {
    const hits: LocalAskDocument[] = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      const score =
        occurrences(entry.lowercaseTitle, needle) * 8 +
        occurrences(entry.lowercaseSearchText, needle) * 2 +
        occurrences(entry.lowercaseContent, needle);
      if (score > 0) hits.push(toAskDocument(entry, score));
    }
    exactHits = hits
      .sort((left, right) => right.score - left.score || (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""))
      .slice(0, limit);
  }
  if (exactHits.length >= limit) return exactHits;

  const queryTokens = [...tokenizeSearchText(needle)];
  if (queryTokens.length < 2) return exactHits;

  // 缺失词按最大 IDF 计入分母，避免单靠一个高频词匹配就通过覆盖率阈值。
  const maxIdf = Math.log(entries.length + 1) + 1;
  let totalQueryIdf = 0;
  for (const token of queryTokens) {
    totalQueryIdf += idf.get(token) ?? maxIdf;
  }

  const seenIds = new Set(exactHits.map((hit) => hit.id));
  const idfHits: LocalAskDocument[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (seenIds.has(entry.id)) continue;
    let matchedCount = 0;
    let matchedIdf = 0;
    let score = 0;
    for (const token of queryTokens) {
      const weight = idf.get(token);
      if (weight === undefined) continue;
      if (entry.titleTokens.has(token)) {
        matchedCount += 1;
        matchedIdf += weight;
        score += weight * 2;
      } else if (entry.tokens.has(token)) {
        matchedCount += 1;
        matchedIdf += weight;
        score += weight;
      }
    }
    if (matchedCount < 2 || matchedIdf / totalQueryIdf < MIN_IDF_COVERAGE) continue;
    idfHits.push(toAskDocument(entry, score));
  }
  if (idfHits.length === 0) return exactHits;
  return [
    ...exactHits,
    ...idfHits
      .sort((left, right) => right.score - left.score || (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""))
      .slice(0, limit - exactHits.length),
  ];
}

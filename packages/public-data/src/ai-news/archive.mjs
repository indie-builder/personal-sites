import { Effect, Schema } from "effect";
import { io } from "@site/effect";
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { aiNewsItemContentSchema } from "./content.ts";

export const ARCHIVE_PATH = "data/ai-news.sqlite";
const DAY_MS = 86400000;
const decodeAiNewsContent = Schema.decodeUnknownSync(aiNewsItemContentSchema);
const decodeAiNewsContentEffect = Schema.decodeUnknownEffect(aiNewsItemContentSchema);

const statementCache = new WeakMap();
const searchCorpusCache = new WeakMap();

function getStatements(db) {
  let cached = statementCache.get(db);
  if (!cached) {
    cached = {};
    statementCache.set(db, cached);
  }
  return cached;
}

function getStatement(db, key, sql) {
  const cached = getStatements(db);
  let statement = cached[key];
  if (!statement) {
    statement = db.prepare(sql);
    cached[key] = statement;
  }
  return statement;
}

function countOccurrencesLower(text, needle, start = 0) {
  let count = 0;
  let index = text.indexOf(needle, start);
  while (index !== -1) {
    count += 1;
    index = text.indexOf(needle, index + needle.length);
  }
  return count;
}

function getReadonlySearchCorpus(db) {
  let corpus = searchCorpusCache.get(db);
  if (corpus) return corpus;
  const rows = db.prepare("SELECT id, content FROM items").all();
  corpus = new Array(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const item = JSON.parse(row.content);
    corpus[i] = {
      extraLc: `${item.reason}\n${item.category}\n${item.sourceName}`.toLowerCase(),
      id: row.id,
      summaryLc: item.summary.toLowerCase(),
      titleLc: item.title.toLowerCase(),
      ts: item.publishedAt ? Date.parse(item.publishedAt) : -Infinity,
    };
  }
  searchCorpusCache.set(db, corpus);
  return corpus;
}

function isCanonicalUtcIso(value) {
  return value.length === 24 && value.charCodeAt(23) === 90 && value.charCodeAt(10) === 84;
}

export function archiveCutoff(now = new Date()) {
  return new Date(Math.floor((now.getTime() + 8 * 3600000) / DAY_MS) * DAY_MS - 8 * 3600000).toISOString();
}

/**
 * 打开每日动态归档。
 * @param {string | Buffer} [filename] 归档路径或包含 SQLite 数据的 Buffer（部署函数内的内联字节）。
 * @param {boolean} [readonly] 默认只读打开。
 */
export function openArchive(filename = ARCHIVE_PATH, readonly = true) {
  const db = new Database(filename, { readonly, fileMustExist: readonly });
  try {
    db.function("news_lower", { deterministic: true }, (value) => String(value).toLowerCase());
    if (readonly) {
      db.pragma("temp_store = MEMORY");
      db.pragma("cache_size = -32000");
      if (typeof filename === "string" && filename !== ":memory:") {
        db.pragma("mmap_size = 67108864");
      }
    } else {
      db.exec(`
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY, published_at TEXT, synced_at TEXT NOT NULL,
        content TEXT NOT NULL, selected INTEGER NOT NULL CHECK(selected IN (0,1))
      );
      CREATE INDEX IF NOT EXISTS items_date ON items(published_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS archive_meta (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL);
    `);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function archiveMetadata(db) {
  const row = getStatement(db, "meta", "SELECT value FROM archive_meta WHERE id = 1").get();
  return row ? JSON.parse(row.value) : null;
}

export function readArchivedItem(db, id) {
  const row = getStatement(db, "itemById", "SELECT content, selected FROM items WHERE id = ?").get(id);
  return row ? { ...JSON.parse(row.content), selected: Boolean(row.selected) } : null;
}

export function readArchivedPage(db, limit, excludedIds = [], offset = 0) {
  const rows =
    excludedIds.length === 0
      ? getStatement(
          db,
          "pageNoExcl",
          "SELECT content, selected FROM items ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?",
        ).all(limit, offset)
      : getStatement(
          db,
          "pageWithExcl",
          `SELECT content, selected FROM items
    WHERE id NOT IN (SELECT value FROM json_each(?))
    ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?`,
        ).all(JSON.stringify(excludedIds), limit, offset);
  return rows.map((row) => ({ ...JSON.parse(row.content), selected: Boolean(row.selected) }));
}

export function readArchivedSitemapRows(db, limit, excludedIds = []) {
  const rows =
    excludedIds.length === 0
      ? getStatement(
          db,
          "sitemapNoExcl",
          "SELECT id, published_at FROM items ORDER BY published_at DESC, id DESC LIMIT ?",
        ).all(limit)
      : getStatement(
          db,
          "sitemapWithExcl",
          `SELECT id, published_at FROM items
    WHERE id NOT IN (SELECT value FROM json_each(?))
    ORDER BY published_at DESC, id DESC LIMIT ?`,
        ).all(JSON.stringify(excludedIds), limit);
  return rows.map((row) => ({ id: row.id, publishedAt: row.published_at }));
}

export function compareNews(left, right) {
  const leftDate = left.publishedAt;
  const rightDate = right.publishedAt;
  let dateOrder = 0;
  if (leftDate !== rightDate) {
    if (!leftDate) {
      dateOrder = 1;
    } else if (!rightDate) {
      dateOrder = -1;
    } else if (isCanonicalUtcIso(leftDate) && isCanonicalUtcIso(rightDate)) {
      dateOrder = rightDate > leftDate ? 1 : -1;
    } else {
      dateOrder = Date.parse(rightDate) - Date.parse(leftDate);
    }
  }
  return dateOrder || (right.id > left.id ? 1 : right.id < left.id ? -1 : 0);
}

export function newsSearchScore(item, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  return (
    countOccurrencesLower(item.title.toLowerCase(), needle) * 8 +
    countOccurrencesLower(item.summary.toLowerCase(), needle) * 2 +
    countOccurrencesLower(`${item.reason}\n${item.category}\n${item.sourceName}`.toLowerCase(), needle)
  );
}

export function searchArchivedItems(db, query, limit, excludedIds = []) {
  const needle = query.trim().toLowerCase();
  if (!needle || limit <= 0) return [];

  if (db.readonly) {
    const corpus = getReadonlySearchCorpus(db);
    const excluded = excludedIds.length > 0 ? new Set(excludedIds) : null;
    const hits = [];
    for (let i = 0; i < corpus.length; i += 1) {
      const entry = corpus[i];
      if (excluded !== null && excluded.has(entry.id)) continue;
      const t = entry.titleLc.indexOf(needle);
      const s = entry.summaryLc.indexOf(needle);
      const x = entry.extraLc.indexOf(needle);
      if (t === -1 && s === -1 && x === -1) continue;
      let score = 0;
      if (t !== -1) score += (1 + countOccurrencesLower(entry.titleLc, needle, t + needle.length)) * 8;
      if (s !== -1) score += (1 + countOccurrencesLower(entry.summaryLc, needle, s + needle.length)) * 2;
      if (x !== -1) score += 1 + countOccurrencesLower(entry.extraLc, needle, x + needle.length);
      hits.push({ entry, score });
    }
    hits.sort((a, b) => {
      const scoreDiff = b.score - a.score;
      if (scoreDiff !== 0) return scoreDiff;
      if (b.entry.ts !== a.entry.ts) return b.entry.ts - a.entry.ts;
      return b.entry.id > a.entry.id ? 1 : b.entry.id < a.entry.id ? -1 : 0;
    });
    const byId = getStatement(db, "itemById", "SELECT content, selected FROM items WHERE id = ?");
    const results = [];
    const topCount = Math.min(limit, hits.length);
    for (let i = 0; i < topCount; i += 1) {
      const { entry, score } = hits[i];
      const row = byId.get(entry.id);
      if (row) results.push({ ...JSON.parse(row.content), selected: Boolean(row.selected), score });
    }
    return results;
  }

  // Writable connections (e.g., unit tests using :memory:) bypass the readonly in-memory index.
  return getStatement(
    db,
    "searchSql",
    `SELECT content, selected FROM items
    WHERE id NOT IN (SELECT value FROM json_each(?))
      AND instr(news_lower(json_extract(content, '$.title') || char(10) ||
        json_extract(content, '$.summary') || char(10) || json_extract(content, '$.reason') || char(10) ||
        json_extract(content, '$.category') || char(10) || json_extract(content, '$.sourceName')), ?) > 0`,
  )
    .all(JSON.stringify(excludedIds), needle)
    .map((row) => {
      const item = JSON.parse(row.content);
      return { ...item, selected: Boolean(row.selected), score: newsSearchScore(item, needle) };
    })
    .sort((a, b) => b.score - a.score || compareNews(a, b))
    .slice(0, limit);
}

/** Stable keyset pagination; never infer completeness from a server's capped page length. */
export function readPublicRows(
  client,
  { cutoff, select = "id,content,selected,published_at,synced_at", changedSince } = {},
) {
  return Effect.gen(function* () {
    const rows = [];
    let lastId;
    let totalCount = null;
    while (true) {
      let request = lastId
        ? client.from("ai_news_public_items").select(select).order("id").limit(500)
        : client.from("ai_news_public_items").select(select, { count: "exact" }).order("id").limit(500);
      if (cutoff) request = request.or(`published_at.lt.${cutoff},and(published_at.is.null,synced_at.lt.${cutoff})`);
      if (changedSince)
        request = request.or(`published_at.gte.${changedSince.cutoff},synced_at.gte.${changedSince.capturedAt}`);
      if (lastId) request = request.gt("id", lastId);
      const { data, count, error } = yield* io("readPublicRows", (signal) => request.abortSignal(signal));
      if (error) return yield* Effect.fail(new Error(`读取每日动态公开投影失败：${error.message}`));
      if (totalCount === null && typeof count === "number") totalCount = count;
      if (!data?.length) return rows;
      rows.push(...data);
      if (totalCount !== null && rows.length >= totalCount) return rows;
      lastId = data.at(-1).id;
    }
  });
}

/** Persist only validated public fields, atomically, retaining all previously archived history. */
export function saveArchive(db, rows, { cutoff, capturedAt }) {
  const validated = rows.map((row) => {
    const content = decodeAiNewsContent(row.content);
    if (
      content.id !== row.id ||
      typeof row.selected !== "boolean" ||
      !Number.isFinite(Date.parse(row.synced_at)) ||
      (content.publishedAt !== null && !Number.isFinite(Date.parse(content.publishedAt)))
    ) {
      throw new Error("每日动态归档行无效。");
    }
    const publishedAt = content.publishedAt ? new Date(content.publishedAt).toISOString() : null;
    if ((publishedAt ?? row.synced_at) >= cutoff) throw new Error("拒绝把未到归档时间的数据写入历史。");
    return {
      id: content.id,
      content: JSON.stringify({ ...content, publishedAt }),
      publishedAt,
      syncedAt: new Date(row.synced_at).toISOString(),
      selected: Number(row.selected),
    };
  });
  db.transaction(() => {
    const upsert = db.prepare(`INSERT INTO items VALUES (@id, @publishedAt, @syncedAt, @content, @selected)
      ON CONFLICT(id) DO UPDATE SET published_at=excluded.published_at, synced_at=excluded.synced_at,
      content=excluded.content, selected=excluded.selected`);
    for (const row of validated) upsert.run(row);
    const digest = createHash("sha256");
    for (const row of db.prepare("SELECT * FROM items ORDER BY id").iterate()) digest.update(JSON.stringify(row));
    const metadata = {
      cutoff,
      capturedAt,
      count: db.prepare("SELECT count(*) AS count FROM items").get().count,
      digest: digest.digest("hex"),
    };
    db.prepare("INSERT OR REPLACE INTO archive_meta VALUES (1, ?)").run(JSON.stringify(metadata));
  })();
  searchCorpusCache.delete(db);
  if (db.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("SQLite 完整性检查失败。");
  return archiveMetadata(db);
}

/** Only remove unchanged rows proven present in the production deployment's archive. */
export function pruneArchivedRows(client, db, deployed, { now = new Date(), dryRun = true } = {}) {
  return Effect.gen(function* () {
    const metadata = archiveMetadata(db);
    if (!metadata || deployed?.digest !== metadata.digest || deployed?.cutoff !== metadata.cutoff) {
      return yield* Effect.fail(new Error("线上归档与本地不一致，拒绝清理 Supabase。"));
    }
    const cutoff = new Date(Math.min(Date.parse(metadata.cutoff), now.getTime() - 3 * DAY_MS)).toISOString();
    const rows = yield* readPublicRows(client, { cutoff });
    const byVersion = new Map();
    for (const row of rows) {
      const archived = readArchivedItem(db, row.id);
      const content = yield* decodeAiNewsContentEffect(row.content);
      if (content.publishedAt) content.publishedAt = new Date(content.publishedAt).toISOString();
      if (!archived || JSON.stringify(archived) !== JSON.stringify({ ...content, selected: row.selected })) continue;
      const ids = byVersion.get(row.synced_at) ?? [];
      ids.push(row.id);
      byVersion.set(row.synced_at, ids);
    }
    const eligible = [...byVersion.values()].reduce((sum, ids) => sum + ids.length, 0);
    if (dryRun) return { dryRun, eligible };
    for (const [syncedAt, ids] of byVersion) {
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        // synced_at is a compare-and-delete guard against a concurrent sync or backfill.
        const { error } = yield* io("pruneArchivedRows", (signal) =>
          client.from("ai_news_public_items").delete().in("id", batch).eq("synced_at", syncedAt).abortSignal(signal),
        );
        if (error) return yield* Effect.fail(new Error(`清理已归档公开投影失败：${error.message}`));
        const { error: rawError } = yield* io("pruneArchivedRows", (signal) =>
          client.from("ai_news_items").delete().in("id", batch).lte("synced_at", syncedAt).abortSignal(signal),
        );
        if (rawError) return yield* Effect.fail(new Error(`清理已归档原始记录失败：${rawError.message}`));
      }
    }
    return { dryRun, eligible };
  });
}

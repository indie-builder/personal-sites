import { attempt } from "@site/effect";
import "@tanstack/react-start/server-only";

import type Database from "better-sqlite3";
import { Effect, Schema, Struct } from "effect";

import { MONTH_PARAM_PATTERN } from "@/lib/archive-atlas-types";
import { curationItemSchema } from "@/lib/curation-schema";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import type { CurationItem, CurationListItem } from "@/lib/curation-types";
import { CURATION_MAX_OFFSET } from "@/lib/page-cache";
import { contentJsonRowSchema, getPublicDatabase } from "@/lib/public-database";

const CURATION_INTERNAL_MAX_LIMIT = 10_000;
const MAX_PAGE_CACHE_ENTRIES = 512;
const MAX_DETAIL_CACHE_ENTRIES = 512;

const curationNeighborRowSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  title: Schema.String.check(Schema.isMinLength(1)),
});
const curationTagRowSchema = Schema.Struct({
  id: Schema.String,
  tags: Schema.String,
});
const curationListSourceSchema = curationItemSchema.mapFields(
  Struct.pick([
    "author",
    "collectedAt",
    "design",
    "id",
    "media",
    "publishedAt",
    "quoteContext",
    "source",
    "summary",
    "tags",
    "text",
    "title",
  ]),
);

const decodeContentJsonRow = Schema.decodeUnknownSync(contentJsonRowSchema);
const decodeCurationItem = Schema.decodeUnknownSync(curationItemSchema);
const decodeCurationListSource = Schema.decodeUnknownSync(curationListSourceSchema);
const decodeCurationNeighborRow = Schema.decodeUnknownSync(curationNeighborRowSchema);
const decodeTagRow = Schema.decodeUnknownSync(curationTagRowSchema);
const decodeTagArray = Schema.decodeUnknownSync(Schema.Array(Schema.String));

const ATTACHMENT_LABELS = {
  animated_gif: "GIF",
  photo: "图片",
  video: "视频",
} as const;
const CURATION_ORDER =
  "collected_at DESC NULLS LAST, collected_order ASC NULLS LAST, published_at DESC NULLS LAST, id DESC";
const DOUYIN_CURATION_ORDER =
  "collected_order ASC NULLS LAST, collected_at DESC NULLS LAST, published_at DESC NULLS LAST, id DESC";
const ORDER_BY_PLATFORM: Record<CurationPlatform, string> = { douyin: DOUYIN_CURATION_ORDER, x: CURATION_ORDER };
const CURATION_PLATFORM = "json_extract(content_json, '$.source.platform')";
const CURATION_DESIGN_INCLUDE = "json_extract(content_json, '$.design.status') = 'include'";
/** 提示词栏目的流归属标签；开放标签只用于筛选，不构成固定枚举。 */
export const PROMPT_TAG = "提示词";
const CURATION_PROMPT_INCLUDE = `EXISTS (SELECT 1 FROM json_each(content_json, '$.tags') WHERE value = '${PROMPT_TAG}')`;
const CURATION_DETAIL_SQL = "SELECT content_json FROM curation_items WHERE id = ?";

type CurationListSource = typeof curationListSourceSchema.Type;
type CurationPageResult = { hasMore: boolean; items: CurationListItem[] };
type CurationTagSummary = { tag: string; count: number; headId: string };
type CurationNeighborEntry = { id: string; title: string };
type CurationNeighborPair = { newer: CurationNeighborEntry | null; older: CurationNeighborEntry | null };
type CurationNeighborContext = "curation" | "design" | "prompts";
type CurationPlatform = "douyin" | "x";

type DatabaseCache = {
  details: Map<string, CurationItem | null>;
  neighbors: Partial<Record<CurationNeighborContext, Map<string, CurationNeighborPair>>>;
  pages: Map<string, CurationPageResult>;
  statements: Map<string, Database.Statement>;
  tags: {
    all?: { list: CurationTagSummary[]; set: Set<string> };
    prompts?: { list: CurationTagSummary[]; set: Set<string> };
  };
};

// curation.sqlite 随部署只读打包，进程内按数据库实例记忆化分页、详情、标签统计与相邻索引，避免每次请求扫全表。
let curationDatabaseCaches = new WeakMap<object, DatabaseCache>();

export function resetCurationCacheForTests() {
  curationDatabaseCaches = new WeakMap();
}

function getDatabaseCache(database: object): DatabaseCache {
  let cache = curationDatabaseCaches.get(database);
  if (!cache) {
    cache = { details: new Map(), neighbors: {}, pages: new Map(), statements: new Map(), tags: {} };
    curationDatabaseCaches.set(database, cache);
  }
  return cache;
}

function getPreparedStatement(database: Database.Database, cache: DatabaseCache, sql: string) {
  let statement = cache.statements.get(sql);
  if (!statement) {
    statement = database.prepare(sql);
    cache.statements.set(sql, statement);
  }
  return statement;
}

function setBoundedEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number) {
  map.delete(key);
  map.set(key, value);
  if (map.size > maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
}

function parseCurationItem(contentJson: string) {
  return decodeCurationItem(JSON.parse(contentJson));
}

function parseCurationListSource(contentJson: string) {
  return decodeCurationListSource(JSON.parse(contentJson));
}

/** 把投影行折成列表条目：media/quoteContext 归并为附件登记词，原文与标签随行。 */
function toCurationListItem(item: CurationListSource): CurationListItem {
  const mediaKinds = [...new Set(item.media.map((media) => media.type))];
  const attachments: string[] = mediaKinds.map((kind) => ATTACHMENT_LABELS[kind]);
  if (item.quoteContext) attachments.push("引用");
  return {
    attachments,
    author: item.author,
    collectedAt: item.collectedAt,
    design: item.design,
    id: item.id,
    media: item.media,
    publishedAt: item.publishedAt,
    source: item.source,
    summary: item.summary,
    tags: item.tags,
    text: item.text,
    title: item.title,
  };
}

function readCurationTagData(promptOnly: boolean, database = getPublicDatabase()) {
  const cache = getDatabaseCache(database);
  const key = promptOnly ? "prompts" : "all";
  const existing = cache.tags[key];
  if (existing) return existing;

  const sql = `SELECT id, json_extract(content_json, '$.tags') AS tags
      FROM curation_items WHERE ${CURATION_PLATFORM} = 'x'${promptOnly ? ` AND ${CURATION_PROMPT_INCLUDE}` : ""} ORDER BY ${CURATION_ORDER}`;
  const rows = getPreparedStatement(database, cache, sql).all();
  const tags = new Map<string, CurationTagSummary>();
  for (const row of rows) {
    const parsed = decodeTagRow(row);
    for (const tag of new Set(decodeTagArray(JSON.parse(parsed.tags)))) {
      const entry = tags.get(tag) ?? { tag, count: 0, headId: parsed.id };
      entry.count += 1;
      tags.set(tag, entry);
    }
  }
  let list: CurationTagSummary[];
  if (promptOnly) {
    // 提示词栏目本身就是总类集合，菜单只列子集内的其余标签，按数量排列，不设固定词表。
    list = [...tags.values()].filter(({ tag }) => tag !== PROMPT_TAG).sort((a, b) => b.count - a.count);
  } else {
    const priority: Record<string, number> = {
      提示词: 9,
      视频提示词: 8,
      软件工程提示词: 7,
      图像提示词: 6,
      写作提示词: 5,
      学习提示词: 4,
      研究提示词: 3,
      助手提示词: 2,
      技能: 1,
    };
    list = [...tags.values()].sort((a, b) => (priority[b.tag] ?? 0) - (priority[a.tag] ?? 0) || b.count - a.count);
  }
  const entry = { list, set: new Set(list.map(({ tag }) => tag)) };
  if (database.readonly) cache.tags[key] = entry;
  return entry;
}

/** 校验标签是否属于当前板块（全库或提示词子集）已发布的公开标签集合。 */
export function isKnownCurationTag(tag: string, promptOnly = false) {
  return readCurationTagData(promptOnly).set.has(tag);
}

function selectCurationRows(
  database: Database.Database,
  cache: DatabaseCache,
  where: string,
  parameters: unknown[],
  offset: number,
  limit: number,
) {
  const sql = `SELECT content_json FROM curation_items WHERE ${where} LIMIT ? OFFSET ?`;
  return getPreparedStatement(database, cache, sql)
    .all(...parameters, limit + 1, offset)
    .map((row) => decodeContentJsonRow(row))
    .map((row) => toCurationListItem(parseCurationListSource(row.content_json)));
}

function getCurationPageByPlatform(
  platform: CurationPlatform,
  offset: number,
  limit: number,
  designOnly = false,
  tag: string | null = null,
  promptOnly = false,
  month: string | null = null,
) {
  if (
    !Number.isSafeInteger(offset)
    || offset < 0
    || offset > CURATION_MAX_OFFSET
    || !Number.isSafeInteger(limit)
    || limit < 1
    || limit > CURATION_INTERNAL_MAX_LIMIT
  ) {
    return Effect.fail(new Error("分页参数无效。"));
  }
  if (month !== null && !MONTH_PARAM_PATTERN.test(month)) {
    return Effect.fail(new Error("月份参数无效。"));
  }
  return attempt("curation.page", () => {
    const database = getPublicDatabase();
    if (tag !== null && !readCurationTagData(promptOnly, database).set.has(tag)) {
      return { hasMore: false, items: [] };
    }
    const cache = getDatabaseCache(database);
    const cacheKey = `${platform}|${designOnly ? 1 : 0}|${promptOnly ? 1 : 0}|${tag ?? ""}|${month ?? ""}|${offset}|${limit}`;
    if (database.readonly) {
      const cached = cache.pages.get(cacheKey);
      if (cached) return { hasMore: cached.hasMore, items: [...cached.items] };
    }
    const where = designOnly
      ? `${CURATION_PLATFORM} = 'x' AND ${CURATION_DESIGN_INCLUDE}`
      : promptOnly
        ? `${CURATION_PLATFORM} = 'x' AND ${CURATION_PROMPT_INCLUDE}`
        : `${CURATION_PLATFORM} = ?`;
    const order = ORDER_BY_PLATFORM[platform];
    const tagClause = tag ? " AND EXISTS (SELECT 1 FROM json_each(content_json, '$.tags') WHERE value = ?)" : "";
    const monthClause = month ? " AND substr(coalesce(collected_at, published_at), 1, 7) = ?" : "";
    const rows = selectCurationRows(
      database,
      cache,
      `${where}${tagClause}${monthClause} ORDER BY ${order}`,
      [...(designOnly || promptOnly ? [] : [platform]), ...(tag ? [tag] : []), ...(month ? [month] : [])],
      offset,
      limit,
    );
    const result: CurationPageResult = { hasMore: rows.length > limit, items: rows.slice(0, limit) };
    if (database.readonly) {
      setBoundedEntry(cache.pages, cacheKey, result, MAX_PAGE_CACHE_ENTRIES);
    }
    return { hasMore: result.hasMore, items: [...result.items] };
  });
}

/** 每日关注：来源拆分后只呈现 X 条目；抖音条目由 /douyin 板块承载。 */
export function getCurationPage(
  offset = 0,
  limit = CURATION_PAGE_SIZE,
  tag: string | null = null,
  month: string | null = null,
) {
  return getCurationPageByPlatform("x", offset, limit, false, tag, false, month);
}

/** 全库主题计数及首条 ID，不受已加载分页限制；首条用于校验返回列表的会话快照。
 *  promptOnly 只在提示词子集内统计全部标签（开放标签，不锁定用途枚举）。 */
export function getCurationTags(promptOnly = false) {
  return attempt("curation.tags", () => [...readCurationTagData(promptOnly).list]);
}

/** 抖音收藏板块：只呈现公开投影中已发布的抖音来源条目。 */
export function getDouyinCurationPage(offset = 0, limit = CURATION_PAGE_SIZE) {
  return getCurationPageByPlatform("douyin", offset, limit);
}

/** 设计收藏：呈现模型判断为设计相关的 X 条目。 */
export function getDesignCurationPage(offset = 0, limit = CURATION_PAGE_SIZE) {
  return getCurationPageByPlatform("x", offset, limit, true);
}

/** 提示词栏目：X 条目中带「提示词」标签的子集，可按其余任意标签筛选同类内容。 */
export function getPromptsCurationPage(offset = 0, limit = CURATION_PAGE_SIZE, tag: string | null = null) {
  return getCurationPageByPlatform("x", offset, limit, false, tag, true);
}

const NEIGHBOR_INCLUDE: Record<CurationNeighborContext, string> = {
  curation: "",
  design: `AND ${CURATION_DESIGN_INCLUDE}`,
  prompts: `AND ${CURATION_PROMPT_INCLUDE}`,
};

function readNeighborIndex(context: CurationNeighborContext) {
  const database = getPublicDatabase();
  const cache = getDatabaseCache(database);
  const existing = cache.neighbors[context];
  if (existing) return existing;

  const index = new Map<string, CurationNeighborPair>();
  for (const platform of ["x", "douyin"] as const) {
    const sql = `SELECT id, title FROM curation_items
      WHERE ${CURATION_PLATFORM} = ?
        ${NEIGHBOR_INCLUDE[context]}
      ORDER BY ${ORDER_BY_PLATFORM[platform]}`;
    const rows = getPreparedStatement(database, cache, sql)
      .all(platform)
      .map((row) => decodeCurationNeighborRow(row));
    for (let position = 0; position < rows.length; position += 1) {
      const current = rows[position]!;
      index.set(current.id, {
        newer: position > 0 ? (rows[position - 1] ?? null) : null,
        older: rows[position + 1] ?? null,
      });
    }
  }
  if (database.readonly) cache.neighbors[context] = index;
  return index;
}

// 剪报簿总量有限（逐条人工策展的点赞），按板块一次建好有序相邻索引并在进程内复用；
// 来源拆分后相邻导航不跨来源：抖音条目只在抖音条目间翻页，X 条目只在 X 条目间翻页；
// 设计收藏与提示词栏目各自在子集内翻页。
export function getCurationNeighbors(id: string, context: CurationNeighborContext = "curation") {
  return attempt("getCurationNeighbors", () => readNeighborIndex(context).get(id) ?? { newer: null, older: null });
}

export function findCurationItem(id: string) {
  return attempt("curation.detail", () => {
    const database = getPublicDatabase();
    const cache = getDatabaseCache(database);
    if (database.readonly && cache.details.has(id)) {
      return cache.details.get(id) ?? null;
    }
    const row = getPreparedStatement(database, cache, CURATION_DETAIL_SQL).get(id);
    const item = row ? parseCurationItem(decodeContentJsonRow(row).content_json) : null;
    if (database.readonly) {
      setBoundedEntry(cache.details, id, item, MAX_DETAIL_CACHE_ENTRIES);
    }
    return item;
  });
}

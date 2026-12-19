import { attempt } from "@site/effect";
import "@tanstack/react-start/server-only";

import { Effect, Schema } from "effect";

import { CURATION_PAGE_SIZE, curationItemSchema } from "@/lib/curation-types";
import type { CurationItem, CurationListItem } from "@/lib/curation-types";
import { CURATION_MAX_OFFSET } from "@/lib/page-cache";
import { contentJsonRowSchema, getPublicDatabase } from "@/lib/public-database";

const CURATION_INTERNAL_MAX_LIMIT = 10_000;

const curationNeighborRowSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  title: Schema.String.check(Schema.isMinLength(1)),
});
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

type CurationTagSummary = { tag: string; count: number; headId: string };
type CurationNeighborEntry = { id: string; title: string };
type CurationNeighborPair = { newer: CurationNeighborEntry | null; older: CurationNeighborEntry | null };
type CurationNeighborContext = "curation" | "design" | "prompts";
type CurationPlatform = "douyin" | "x";

type DatabaseCache = {
  neighbors: Partial<Record<CurationNeighborContext, Map<string, CurationNeighborPair>>>;
  tags: {
    all?: { list: CurationTagSummary[]; set: Set<string> };
    prompts?: { list: CurationTagSummary[]; set: Set<string> };
  };
};

// curation.sqlite 随部署只读打包，进程内按数据库实例记忆化标签统计与相邻索引，避免每次请求扫全表。
let curationDatabaseCaches = new WeakMap<object, DatabaseCache>();

export function resetCurationCacheForTests() {
  curationDatabaseCaches = new WeakMap();
}

function getDatabaseCache(database: object): DatabaseCache {
  let cache = curationDatabaseCaches.get(database);
  if (!cache) {
    cache = { neighbors: {}, tags: {} };
    curationDatabaseCaches.set(database, cache);
  }
  return cache;
}

function parseCurationItem(contentJson: string) {
  return Schema.decodeUnknownSync(curationItemSchema)(JSON.parse(contentJson));
}

/** 把投影行折成列表条目：media/quoteContext 归并为附件登记词，原文与标签随行。 */
function toCurationListItem(item: CurationItem): CurationListItem {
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

function readCurationTagData(promptOnly: boolean) {
  const database = getPublicDatabase();
  const cache = getDatabaseCache(database);
  const key = promptOnly ? "prompts" : "all";
  const existing = cache.tags[key];
  if (existing) return existing;

  const rows = database
    .prepare(
      `SELECT id, json_extract(content_json, '$.tags') AS tags
      FROM curation_items WHERE ${CURATION_PLATFORM} = 'x'${promptOnly ? ` AND ${CURATION_PROMPT_INCLUDE}` : ""} ORDER BY ${CURATION_ORDER}`,
    )
    .all();
  const tags = new Map<string, CurationTagSummary>();
  const rowSchema = Schema.Struct({ id: Schema.String, tags: Schema.String });
  for (const row of rows) {
    const parsed = Schema.decodeUnknownSync(rowSchema)(row);
    for (const tag of new Set(Schema.decodeUnknownSync(Schema.Array(Schema.String))(JSON.parse(parsed.tags)))) {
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
  cache.tags[key] = entry;
  return entry;
}

/** 校验标签是否属于当前板块（全库或提示词子集）已发布的公开标签集合。 */
export function isKnownCurationTag(tag: string, promptOnly = false) {
  return readCurationTagData(promptOnly).set.has(tag);
}

function selectCurationRows(where: string, parameters: unknown[], offset: number, limit: number) {
  return getPublicDatabase()
    .prepare(`SELECT content_json FROM curation_items WHERE ${where} LIMIT ? OFFSET ?`)
    .all(...parameters, limit + 1, offset)
    .map((row) => Schema.decodeUnknownSync(contentJsonRowSchema)(row))
    .map((row) => toCurationListItem(parseCurationItem(row.content_json)));
}

function getCurationPageByPlatform(
  platform: CurationPlatform,
  offset: number,
  limit: number,
  designOnly = false,
  tag: string | null = null,
  promptOnly = false,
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
  return attempt("curation.page", () => {
    if (tag !== null && !isKnownCurationTag(tag, promptOnly)) {
      return { hasMore: false, items: [] };
    }
    const where = designOnly
      ? `${CURATION_PLATFORM} = 'x' AND ${CURATION_DESIGN_INCLUDE}`
      : promptOnly
        ? `${CURATION_PLATFORM} = 'x' AND ${CURATION_PROMPT_INCLUDE}`
        : `${CURATION_PLATFORM} = ?`;
    const order = ORDER_BY_PLATFORM[platform];
    const items = selectCurationRows(
      `${where}${tag ? " AND EXISTS (SELECT 1 FROM json_each(content_json, '$.tags') WHERE value = ?)" : ""} ORDER BY ${order}`,
      [...(designOnly || promptOnly ? [] : [platform]), ...(tag ? [tag] : [])],
      offset,
      limit,
    );
    return { hasMore: items.length > limit, items: items.slice(0, limit) };
  });
}

/** 每日关注：来源拆分后只呈现 X 条目；抖音条目由 /douyin 板块承载。 */
export function getCurationPage(offset = 0, limit = CURATION_PAGE_SIZE, tag: string | null = null) {
  return getCurationPageByPlatform("x", offset, limit, false, tag);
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
    const rows = database
      .prepare(
        `SELECT id, title FROM curation_items
      WHERE ${CURATION_PLATFORM} = ?
        ${NEIGHBOR_INCLUDE[context]}
      ORDER BY ${ORDER_BY_PLATFORM[platform]}`,
      )
      .all(platform)
      .map((row) => Schema.decodeUnknownSync(curationNeighborRowSchema)(row));
    for (let position = 0; position < rows.length; position += 1) {
      const current = rows[position]!;
      index.set(current.id, {
        newer: position > 0 ? (rows[position - 1] ?? null) : null,
        older: rows[position + 1] ?? null,
      });
    }
  }
  cache.neighbors[context] = index;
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
    const row = getPublicDatabase().prepare("SELECT content_json FROM curation_items WHERE id = ?").get(id);
    if (!row) return null;
    return parseCurationItem(Schema.decodeUnknownSync(contentJsonRowSchema)(row).content_json);
  });
}

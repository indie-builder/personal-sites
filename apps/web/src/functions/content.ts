import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { Effect } from "effect";

import { getAiNewsItem, getAiNewsPage } from "@/lib/ai-news";
import { MONTH_PARAM_PATTERN } from "@/lib/archive-atlas-types";
import {
  findCurationItem,
  getCurationNeighbors,
  getCurationPage,
  getCurationTags,
  getDesignCurationPage,
  getDouyinCurationPage,
  getPromptsCurationPage,
  PROMPT_TAG,
} from "@/lib/curation";
import type { CurationListItem } from "@/lib/curation-types";
import { getOpenSourceEntry, getOpenSourceListEntries } from "@/lib/open-source";
import { AI_NEWS_MAX_OFFSET, CURATION_MAX_OFFSET, NEGATIVE_CACHE_CONTROL, SAFE_ID_PATTERN } from "@/lib/page-cache";
import { PUBLIC_FEED_CACHE_CONTROL, STATIC_FEED_CACHE_CONTROL } from "@/lib/paginated-route";
import { findRelatedClippingsForCuration, findRelatedClippingsForOpenSource } from "@/lib/related-clippings.server";

// 页面数据的全部服务端读取集中在这组 server functions：loader 在浏览器端也会执行，
// 这里是 SQLite/Supabase 读取与客户端 bundle 之间唯一的合法边界。
// `.validator(...)` 会同时打包进客户端与服务端，使用零依赖纯函数校验避免把 effect/Schema 拉进首屏主包。

const AI_NEWS_SERVER_FN_CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=86400";
const AI_NEWS_MAX_LIMIT = 50;
const CURATION_MAX_LIMIT = 20;

// 每日关注、抖音收藏与提示词列表页不展示 design 分类明细，仅在 Web 专属 server functions
// 中剥离该字段以减小 SSR 脱水 HTML；/api/* 与 fetchDesignPage 保持原样供原生客户端与设计页消费。
function stripUnusedDesign<T extends { items: CurationListItem[] }>(page: T): T {
  let changed = false;
  const items = page.items.map((item) => {
    if (item.design === null) return item;
    changed = true;
    return { ...item, design: null };
  });
  return changed ? { ...page, items } : page;
}

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("请求参数格式无效。");
  }
  return input as Record<string, unknown>;
}

function parseBoundedInt(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("分页参数无效。");
  }
  return value;
}

function parseSafeId(value: unknown): string {
  if (typeof value !== "string" || !SAFE_ID_PATTERN.test(value)) {
    throw new Error("内容标识无效。");
  }
  return value;
}

function parseOptionalTag(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") throw new Error("标签参数无效。");
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 40) throw new Error("标签参数无效。");
  return trimmed;
}

function validatePageInput(input: unknown, maxLimit: number, maxOffset: number) {
  const record = asRecord(input ?? {});
  return {
    limit: parseBoundedInt(record.limit, 1, maxLimit),
    offset: parseBoundedInt(record.offset, 0, maxOffset),
  };
}

function parseOptionalMonth(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || !MONTH_PARAM_PATTERN.test(value)) {
    throw new Error("月份参数无效。");
  }
  return value;
}

function validateTaggedCurationPageInput(input: unknown) {
  const record = asRecord(input ?? {});
  return {
    limit: record.limit === undefined ? undefined : parseBoundedInt(record.limit, 1, CURATION_MAX_LIMIT),
    month: parseOptionalMonth(record.month),
    offset: record.offset === undefined ? undefined : parseBoundedInt(record.offset, 0, CURATION_MAX_OFFSET),
    tag: parseOptionalTag(record.tag),
  };
}

function validateCurationContext(value: unknown): "curation" | "design" | "prompts" {
  if (value === "curation" || value === "design" || value === "prompts") return value;
  throw new Error("板块参数无效。");
}

function getActiveRequest(): Request | null {
  try {
    return getRequest();
  } catch {
    return null;
  }
}

function setPublicServerFnCacheControl(value: string) {
  const request = getActiveRequest();
  if (!request) return;
  if (URL.parse(request.url)?.pathname.startsWith("/_serverFn/")) {
    setResponseHeader("Cache-Control", value);
  }
}

/** 详情未命中时同时作用于 `/_serverFn/*` 与 SSR 404 HTML，防止随机 ID 绕过边缘缓存打穿数据源。 */
function setMissingResponseCacheControl() {
  if (!getActiveRequest()) return;
  setResponseHeader("Cache-Control", NEGATIVE_CACHE_CONTROL);
}

async function runServerRead<A>(effect: Effect.Effect<A, Error>, label: string) {
  const signal = getActiveRequest()?.signal;
  try {
    return await Effect.runPromise(effect, signal ? { signal } : undefined);
  } catch (error) {
    console.error(`读取${label}失败`, error);
    throw new Error(`暂时无法读取${label}。`);
  }
}

/** 每日动态分页（首页与 /ai-news 首屏；合并 SQLite 历史与 Supabase 增量）。 */
export const fetchAiNewsPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => validatePageInput(input, AI_NEWS_MAX_LIMIT, AI_NEWS_MAX_OFFSET))
  .handler(async ({ data }) => {
    const page = await runServerRead(getAiNewsPage(data.offset, data.limit), "每日动态");
    setPublicServerFnCacheControl(AI_NEWS_SERVER_FN_CACHE_CONTROL);
    return page;
  });

/** 每日动态单条详情。 */
export const fetchAiNewsItem = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ id: parseSafeId(asRecord(input).id) }))
  .handler(async ({ data }) => {
    const item = await runServerRead(getAiNewsItem(data.id), "每日动态详情");
    if (item) setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    else setMissingResponseCacheControl();
    return item;
  });

/** 每日关注首屏：分页 + 全部标签（TaggedCurationStream 的筛选菜单数据）。 */
export const fetchCurationFeed = createServerFn({ method: "GET" })
  .validator((input: unknown) => validateTaggedCurationPageInput(input))
  .handler(async ({ data }) => {
    const result = await runServerRead(
      Effect.all({
        page: getCurationPage(data.offset ?? 0, data.limit ?? CURATION_MAX_LIMIT, data.tag ?? null, data.month ?? null),
        tags: getCurationTags(),
      }),
      "每日关注",
    );
    setPublicServerFnCacheControl(STATIC_FEED_CACHE_CONTROL);
    return { ...result, page: stripUnusedDesign(result.page) };
  });

/** 设计收藏首屏分页。 */
export const fetchDesignPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => validatePageInput(input, CURATION_MAX_LIMIT, CURATION_MAX_OFFSET))
  .handler(async ({ data }) => {
    const page = await runServerRead(getDesignCurationPage(data.offset, data.limit), "设计收藏");
    setPublicServerFnCacheControl(STATIC_FEED_CACHE_CONTROL);
    return page;
  });

/** 抖音收藏首屏分页。 */
export const fetchDouyinPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => validatePageInput(input, CURATION_MAX_LIMIT, CURATION_MAX_OFFSET))
  .handler(async ({ data }) => {
    const page = await runServerRead(getDouyinCurationPage(data.offset, data.limit), "抖音收藏");
    setPublicServerFnCacheControl(STATIC_FEED_CACHE_CONTROL);
    return stripUnusedDesign(page);
  });

/** 提示词栏目首屏：提示词子集分页 + 子集内全部标签（开放标签筛选菜单数据）。 */
export const fetchPromptsPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => validateTaggedCurationPageInput(input))
  .handler(async ({ data }) => {
    const result = await runServerRead(
      Effect.all({
        page: getPromptsCurationPage(data.offset ?? 0, data.limit ?? CURATION_MAX_LIMIT, data.tag ?? null),
        tags: getCurationTags(true),
      }),
      "提示词",
    );
    setPublicServerFnCacheControl(STATIC_FEED_CACHE_CONTROL);
    return { ...result, page: stripUnusedDesign(result.page) };
  });

/** 开源关注列表全量条目。 */
export const fetchOpenSourceEntries = createServerFn({ method: "GET" })
  .handler(async () => {
    const entries = await runServerRead(getOpenSourceListEntries(), "开源关注");
    setPublicServerFnCacheControl(STATIC_FEED_CACHE_CONTROL);
    return entries;
  });

/** 开源关注单条详情（含解析文档与延伸剪报）。 */
export const fetchOpenSourceEntry = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ slug: parseSafeId(asRecord(input).slug) }))
  .handler(async ({ data }) => {
    const { entry, related } = await runServerRead(
      Effect.all({
        entry: getOpenSourceEntry(data.slug),
        related: findRelatedClippingsForOpenSource(data.slug).pipe(Effect.catch(() => Effect.succeed([]))),
      }),
      "开源关注详情",
    );
    if (entry) {
      setPublicServerFnCacheControl(STATIC_FEED_CACHE_CONTROL);
      return { ...entry, related };
    }
    setMissingResponseCacheControl();
    return null;
  });

/** 剪报详情（curation、design 与 prompts 板块共用；design 只放行 include 状态条目，
 *  prompts 只放行带「提示词」标签的条目）。
 *  条目、相邻剪报与延伸剪报互不依赖，并行取回。 */
export const fetchCurationEntry = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const record = asRecord(input);
    return {
      context: validateCurationContext(record.context),
      id: parseSafeId(record.id),
    };
  })
  .handler(async ({ data }) => {
    const { item, neighbors, related } = await runServerRead(
      Effect.all({
        item: findCurationItem(data.id),
        neighbors: getCurationNeighbors(data.id, data.context),
        related: findRelatedClippingsForCuration(data.id).pipe(Effect.catch(() => Effect.succeed([]))),
      }),
      "策展详情",
    );
    if (!item || (data.context === "design" && item.design?.status !== "include")) {
      setMissingResponseCacheControl();
      return null;
    }
    if (data.context === "prompts" && !item.tags.includes(PROMPT_TAG)) {
      setMissingResponseCacheControl();
      return null;
    }
    setPublicServerFnCacheControl(STATIC_FEED_CACHE_CONTROL);
    return { item, neighbors, related };
  });

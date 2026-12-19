import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { Effect, Schema } from "effect";

import { getAiNewsItem, getAiNewsPage } from "@/lib/ai-news";
import { AI_NEWS_PAGE_SIZE } from "@/lib/ai-news-types";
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
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import { getOpenSourceEntry, getOpenSourceListEntries } from "@/lib/open-source";
import { AI_NEWS_MAX_OFFSET, CURATION_MAX_OFFSET, NEGATIVE_CACHE_CONTROL, SAFE_ID_PATTERN } from "@/lib/page-cache";
import { PUBLIC_FEED_CACHE_CONTROL } from "@/lib/paginated-route";

// 页面数据的全部服务端读取集中在这组 server functions：loader 在浏览器端也会执行，
// 这里是 SQLite/Supabase 读取与客户端 bundle 之间唯一的合法边界。

const AI_NEWS_SERVER_FN_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=600";

const boundedInt = (min: number, max: number) =>
  Schema.Number.check(Schema.isFinite())
    .check(Schema.isInt())
    .check(Schema.isGreaterThanOrEqualTo(min))
    .check(Schema.isLessThanOrEqualTo(max));

const safeIdSchema = Schema.String.check(Schema.isPattern(SAFE_ID_PATTERN));
const boundedTagSchema = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1)), Schema.check(Schema.isMaxLength(40)));

const aiNewsPageInput = Schema.Struct({
  limit: boundedInt(1, AI_NEWS_PAGE_SIZE),
  offset: boundedInt(0, AI_NEWS_MAX_OFFSET),
});

const curationPageInput = Schema.Struct({
  limit: boundedInt(1, CURATION_PAGE_SIZE),
  offset: boundedInt(0, CURATION_MAX_OFFSET),
});

const taggedCurationPageInput = Schema.Struct({
  limit: Schema.optional(boundedInt(1, CURATION_PAGE_SIZE)),
  offset: Schema.optional(boundedInt(0, CURATION_MAX_OFFSET)),
  tag: Schema.optional(Schema.NullOr(boundedTagSchema)),
});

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
  .validator((input: unknown) => Schema.decodeUnknownSync(aiNewsPageInput)(input ?? {}))
  .handler(async ({ data }) => {
    const page = await runServerRead(getAiNewsPage(data.offset, data.limit), "每日动态");
    setPublicServerFnCacheControl(AI_NEWS_SERVER_FN_CACHE_CONTROL);
    return page;
  });

/** 每日动态单条详情。 */
export const fetchAiNewsItem = createServerFn({ method: "GET" })
  .validator((input: unknown) => Schema.decodeUnknownSync(Schema.Struct({ id: safeIdSchema }))(input))
  .handler(async ({ data }) => {
    const item = await runServerRead(getAiNewsItem(data.id), "每日动态详情");
    if (item) setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    else setMissingResponseCacheControl();
    return item;
  });

/** 每日关注首屏：分页 + 全部标签（TaggedCurationStream 的筛选菜单数据）。 */
export const fetchCurationFeed = createServerFn({ method: "GET" })
  .validator((input: unknown) => Schema.decodeUnknownSync(taggedCurationPageInput)(input ?? {}))
  .handler(async ({ data }) => {
    const result = await runServerRead(
      Effect.all({
        page: getCurationPage(data.offset ?? 0, data.limit ?? CURATION_PAGE_SIZE, data.tag ?? null),
        tags: getCurationTags(),
      }),
      "每日关注",
    );
    setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    return result;
  });

/** 设计收藏首屏分页。 */
export const fetchDesignPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => Schema.decodeUnknownSync(curationPageInput)(input ?? {}))
  .handler(async ({ data }) => {
    const page = await runServerRead(getDesignCurationPage(data.offset, data.limit), "设计收藏");
    setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    return page;
  });

/** 抖音收藏首屏分页。 */
export const fetchDouyinPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => Schema.decodeUnknownSync(curationPageInput)(input ?? {}))
  .handler(async ({ data }) => {
    const page = await runServerRead(getDouyinCurationPage(data.offset, data.limit), "抖音收藏");
    setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    return page;
  });

/** 提示词栏目首屏：提示词子集分页 + 子集内全部标签（开放标签筛选菜单数据）。 */
export const fetchPromptsPage = createServerFn({ method: "GET" })
  .validator((input: unknown) => Schema.decodeUnknownSync(taggedCurationPageInput)(input ?? {}))
  .handler(async ({ data }) => {
    const result = await runServerRead(
      Effect.all({
        page: getPromptsCurationPage(data.offset ?? 0, data.limit ?? CURATION_PAGE_SIZE, data.tag ?? null),
        tags: getCurationTags(true),
      }),
      "提示词",
    );
    setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    return result;
  });

/** 开源关注列表全量条目。 */
export const fetchOpenSourceEntries = createServerFn({ method: "GET" })
  .handler(async () => {
    const entries = await runServerRead(getOpenSourceListEntries(), "开源关注");
    setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    return entries;
  });

/** 开源关注单条详情（含解析文档）。 */
export const fetchOpenSourceEntry = createServerFn({ method: "GET" })
  .validator((input: unknown) => Schema.decodeUnknownSync(Schema.Struct({ slug: safeIdSchema }))(input))
  .handler(async ({ data }) => {
    const entry = await runServerRead(getOpenSourceEntry(data.slug), "开源关注详情");
    if (entry) setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    else setMissingResponseCacheControl();
    return entry;
  });

/** 剪报详情（curation、design 与 prompts 板块共用；design 只放行 include 状态条目，
 *  prompts 只放行带「提示词」标签的条目）。
 *  条目与相邻剪报互不依赖，按 Vercel async-parallel 规则并行取回；非存在/被排除
 *  条目最多浪费一次相邻查询（有索引），换取详情视图少一串行往返。 */
export const fetchCurationEntry = createServerFn({ method: "GET" })
  .validator((input: unknown) =>
    Schema.decodeUnknownSync(
      Schema.Struct({ context: Schema.Literals(["curation", "design", "prompts"]), id: safeIdSchema }),
    )(input))
  .handler(async ({ data }) => {
    const { item, neighbors } = await runServerRead(
      Effect.all({ item: findCurationItem(data.id), neighbors: getCurationNeighbors(data.id, data.context) }),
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
    setPublicServerFnCacheControl(PUBLIC_FEED_CACHE_CONTROL);
    return { item, neighbors };
  });

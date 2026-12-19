import { Cause, Clock, Effect, Exit } from "effect";
import { attempt, io } from "@site/effect";
import { createClient } from "@supabase/supabase-js";

import { createSupabaseServiceClient } from "../supabase.mjs";
import { createSupabaseAiNewsStateStore } from "./state.mjs";

// 上游 AI 资讯聚合接口：匿名只读、无需密钥。精选与全部动态两个 feed 都同步原始数据，
// 公开投影只保留页面需要的字段，且只收录有第三方原文链接的条目（不回跳上游站点）。
// 注意 feed 顺序：all 在前、selected 在后，同一条目同时命中时 selected 标记以精选为准。
// 上游原生时间窗只有 24h 和 7d：日常增量走 24h，--backfill 走 7d 全量回填。
const ENDPOINT_BASE = "https://aihot.virxact.com/api/v1/items";
const FEED_MODES = ["all", "selected"];
const PAGE_LIMIT = 100;
const MAX_PAGES = 5;
const BACKFILL_MAX_PAGES = 60;
const PAGE_TIMEOUT_MS = 15_000;
const MAX_FEED_PAGE_BYTES = 5 * 1024 * 1024;
const RETENTION_MS = 8 * 24 * 60 * 60 * 1000;

function isHttpUrl(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
}

async function readBoundedJson(response, maxBytes) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    response.body?.cancel?.().catch(() => {});
    throw new Error(`上游动态响应超过大小上限（${maxBytes} bytes）。`);
  }
  if (!response.body) {
    if (typeof response.text === "function") {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new Error(`上游动态响应超过大小上限（${maxBytes} bytes）。`);
      }
      return JSON.parse(text);
    }
    const payload = await response.json();
    if (Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8") > maxBytes) {
      throw new Error(`上游动态响应超过大小上限（${maxBytes} bytes）。`);
    }
    return payload;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new Error(`上游动态响应超过大小上限（${maxBytes} bytes）。`);
      }
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function requireEnvironment(env, key) {
  const value = env[key];
  if (!value) throw new Error(`缺少 ${key}；请仅在本机或部署环境中配置。`);
  return value;
}

/** 上游条目 → 公开投影；没有合法 http/https 第三方原文链接的条目返回 null（不同步到公开表）。 */
export function toPublicAiNewsItem(raw) {
  const url = raw?.links?.original;
  if (!raw?.id || !raw?.title || !isHttpUrl(url)) return null;
  return {
    category: typeof raw.category === "string" ? raw.category : "",
    id: raw.id,
    publishedAt: typeof raw.publishedAt === "string" ? raw.publishedAt : null,
    reason: stripEmoji(typeof raw.reason === "string" ? raw.reason : ""),
    score: typeof raw.score === "number" ? raw.score : null,
    sourceName: typeof raw.source?.name === "string" ? raw.source.name : "",
    summary: stripEmoji(typeof raw.summary === "string" ? raw.summary : ""),
    title: stripEmoji(raw.title),
    url,
  };
}

// 上游摘要里常残留原文 emoji，与站内单色平面语言冲突，投影时统一清洗。
const EMOJI_PATTERN = /[‍\u{1F000}-\u{1FAFF}☀-➿⬀-⯿][\u{FE0E}\u{FE0F}]?/gu;

export function stripEmoji(text) {
  return text
    .replace(EMOJI_PATTERN, "")
    .replace(/[\t ]{2,}/g, " ")
    .replace(/ +([,.;:!?，。；：！？、）】」])/gu, "$1")
    .trim();
}

/** 把一次抓取到的条目组装成私有表/公开表的 upsert 行。 */
export function buildSyncRows(items, mode, now) {
  const privateRows = [];
  const publicRows = [];
  for (const raw of items) {
    if (!raw?.id) continue;
    privateRows.push({
      feeds: [mode],
      id: raw.id,
      published_at: typeof raw.publishedAt === "string" ? raw.publishedAt : null,
      raw_payload: raw,
      synced_at: now,
    });
    const content = toPublicAiNewsItem(raw);
    if (content) {
      const row = {
        content,
        id: content.id,
        published_at: content.publishedAt,
        synced_at: now,
      };
      // all feed 不得携带 selected：upsert 会把它写进同 id 的已有行并抹掉精选标记，
      // 而恢复要靠末尾一次独立写入，其间公开表会读到零精选。省略该列则 upsert 不覆盖，
      // 新条目走建表默认值 false。
      if (mode === "selected") row.selected = true;
      publicRows.push(row);
    }
  }
  return { privateRows, publicRows };
}

export function fetchFeed(mode, { etag = null, fetchImpl = fetch, maxPages = MAX_PAGES, window = "24h" } = {}) {
  return Effect.gen(function* () {
    const items = [];
    let cursor = null;
    let nextEtag = etag;
    for (let page = 0; page < maxPages; page += 1) {
      const params = new URLSearchParams({
        by: "timeline",
        limit: String(PAGE_LIMIT),
        mode,
        window,
      });
      if (cursor) params.set("cursor", cursor);
      const headers = { accept: "application/json" };
      if (page === 0 && etag) headers["if-none-match"] = etag;
      const { response, payload } = yield* io("fetchFeed", async (signal) => {
        const pageSignal = AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]);
        const response = await fetchImpl(`${ENDPOINT_BASE}?${params}`, { headers, signal: pageSignal });
        const payload = response.ok && response.status !== 304 ? await readBoundedJson(response, MAX_FEED_PAGE_BYTES) : null;
        if (!response.ok || response.status === 304) response.body?.cancel?.().catch(() => {});
        return { response, payload };
      });
      if (page === 0 && response.status === 304) return { changed: false, items: [] };
      if (!response.ok) return yield* Effect.fail(new Error(`抓取上游 ${mode} 动态失败：HTTP ${response.status}`));
      if (page === 0) nextEtag = response.headers.get("etag") ?? etag;
      if (!Array.isArray(payload?.items)) return yield* Effect.fail(new Error(`上游 ${mode} 动态响应缺少 items 数组。`));
      items.push(...payload.items);
      cursor = payload.page?.hasMore ? (payload.page?.nextCursor ?? null) : null;
      if (!cursor) break;
    }
    return { changed: true, etag: nextEtag, items };
  });
}

/**
 * 由 Supabase Cron（或 GitHub 手动/每日回填）驱动：增量（默认，24h 窗口）或回填（7d 窗口）。
 * upsert 到 Supabase 后仅清理 8 天前的原始备份。增量带 If-None-Match，feed 无变化时跳过重写；
 * 回填始终是完整抓取。租约与 ETag 统一保存在 Supabase，所有执行入口共享同一状态。
 */
export function syncAiNews({
  backfill = false,
  env = process.env,
  clientFactory = createClient,
  fetchImpl = fetch,
  now,
  stateStore: providedStateStore,
} = {}) {
  return Effect.scoped(
    Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const syncNow = now ?? new Date(started);
      const client = yield* attempt("ai-news.client", () =>
        createSupabaseServiceClient(
          requireEnvironment(env, "SUPABASE_URL"),
          requireEnvironment(env, "SUPABASE_SERVICE_ROLE_KEY"),
          clientFactory,
        ),
      );
      const stateStore = providedStateStore ?? createSupabaseAiNewsStateStore(client);
      const lease = yield* restore(stateStore.acquire({ now: syncNow }));
      if (!lease.acquired) return { backfill, modes: {}, publicCount: 0, skipped: true };

      yield* Effect.addFinalizer((exit) => Exit.isFailure(exit)
        ? stateStore.fail({ token: lease.token, error: Cause.squash(exit.cause) }).pipe(
            Effect.interruptible,
            Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail(new Error("记录同步失败状态超时。")) }),
            Effect.catch((error) => Effect.sync(() => console.error("记录每日动态失败状态时出错", error))),
          )
        : Effect.void);
      const assertOwned = Effect.gen(function* () {
        const elapsed = (yield* Clock.currentTimeMillis) - started;
        yield* stateStore.assertOwned({ token: lease.token, now: new Date(syncNow.getTime() + elapsed) });
      });
      const state = { etags: backfill ? {} : { ...lease.etags } };
      const window = backfill ? "7d" : "24h";
      const maxPages = backfill ? BACKFILL_MAX_PAGES : MAX_PAGES;

      const fetchedAt = syncNow.toISOString();
      const stats = { backfill, modes: {}, publicCount: 0, skipped: false };
      const program = Effect.gen(function* () {
        // 精选集合的权威来源：selected feed 本轮有更新时以它的条目为准，未更新时沿用库里的现状。
        // 记下读到的现状，末尾只复位掉出精选的那部分。
        const { data: previousSelected, error: selectedReadError } = yield* io("ai-news.supabase", (signal) =>
          client.from("ai_news_public_items").select("id").eq("selected", true).abortSignal(signal),
        );
        if (selectedReadError)
          return yield* Effect.fail(new Error(`读取每日动态精选标记失败：${selectedReadError.message}`));
        const previousSelectedIds = new Set((previousSelected ?? []).map((row) => row.id));
        let selectedIds = new Set(previousSelectedIds);

        for (const mode of FEED_MODES) {
          const feed = yield* fetchFeed(mode, {
            etag: state.etags[mode],
            fetchImpl,
            maxPages,
            window,
          });
          if (!feed.changed) {
            stats.modes[mode] = { changed: false, count: null };
            continue;
          }
          state.etags[mode] = feed.etag;
          const { privateRows, publicRows } = buildSyncRows(feed.items, mode, fetchedAt);

          for (const [table, rows, label] of [
            ["ai_news_items", privateRows, "原始数据"],
            ["ai_news_public_items", publicRows, "公开投影"],
          ]) {
            if (rows.length === 0) continue;
            yield* assertOwned;
            const { error } = yield* io("ai-news.supabase", (signal) => client.from(table).upsert(rows, { onConflict: "id" }).abortSignal(signal));
            if (error) return yield* Effect.fail(new Error(`写入 Supabase 每日动态${label}失败：${error.message}`));
          }
          if (mode === "selected") selectedIds = new Set(publicRows.map((row) => row.id));
          stats.publicCount += publicRows.length;
          stats.modes[mode] = { changed: true, count: feed.items.length };
        }

        // 只复位掉出精选 feed 的旧条目。仍在精选的行从不被写成 false，公开表因此不会读到零精选。
        const droppedSelectedIds = [...previousSelectedIds].filter((id) => !selectedIds.has(id));
        if (droppedSelectedIds.length > 0) {
          yield* assertOwned;
          const { error } = yield* io("ai-news.selected", (signal) =>
            client
              .from("ai_news_public_items")
              .update({ selected: false, synced_at: fetchedAt })
              .in("id", droppedSelectedIds).abortSignal(signal),
          );
          if (error) return yield* Effect.fail(new Error(`复位每日动态精选标记失败：${error.message}`));
        }

        // 公开数据只能在已部署归档验证后清理；原始备份维持原有 8 天保留期。
        const cutoff = new Date(syncNow.getTime() - RETENTION_MS).toISOString();
        const stale = `published_at.lt.${cutoff},and(published_at.is.null,synced_at.lt.${cutoff})`;
        yield* assertOwned;
        const { error: cleanupError } = yield* io("ai-news.supabase", (signal) =>
          client.from("ai_news_items").delete().or(stale).abortSignal(signal),
        );
        if (cleanupError) return yield* Effect.fail(new Error(`清理每日动态原始数据失败：${cleanupError.message}`));

        yield* assertOwned;
        yield* stateStore.succeed({
          token: lease.token,
          etags: backfill ? lease.etags : state.etags,
          stats,
        });
        return stats;
      });
      return yield* restore(program);
    })),
  ).pipe(Effect.timeoutOrElse({
    duration: "3 minutes",
    orElse: () => Effect.fail(new Error("每日动态同步超过 3 分钟期限。")),
  }));
}

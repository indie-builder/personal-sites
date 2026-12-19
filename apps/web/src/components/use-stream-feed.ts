"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { getCurationScrollTarget, observeCurationScrollEnd } from "./curation-scroll";

type StreamPage<Item> = {
  error?: string;
  hasMore: boolean;
  items: Item[];
};

type StreamSnapshotState<Item, Extra> = Extra & {
  hasMore: boolean;
  items: Item[];
  scrollTop: number;
};

/** createStreamSnapshot（components/stream-snapshot.ts）实例的最小接口。 */
interface StreamSnapshotAdapter<Item, Extra> {
  read(
    headId: string | undefined,
    storageKey?: string,
  ): (StreamSnapshotState<Item, Extra> & { savedAt: number }) | null;
  to(state: StreamSnapshotState<Item, Extra>, now?: number): object;
  write(snapshot: object, storageKey?: string): void;
}

/** 加载更多的请求上限；超时后走可重试的兜底提示，不让骨架无限转下去。 */
const STREAM_FETCH_TIMEOUT_MS = 10_000;

/**
 * 请求下一页流数据。成功返回分页负载；失败返回面向访客的错误文案：
 * 只有服务端 JSON 里明确给出的非空 error 才原样展示，网络中断、超时或网关
 * 返回的 HTML 错误页（json() 抛 SyntaxError）一律回落到兜底提示。
 * 形状非法的 2xx 响应（items 非数组、hasMore 缺失）与失败同权回落，
 * 避免 updater 里的 TypeError 逃逸出错误 UI。
 */
export async function requestStreamPage<Item>(
  url: string,
  fallbackError: string,
  externalSignal?: AbortSignal,
): Promise<StreamPage<Item> | string> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), STREAM_FETCH_TIMEOUT_MS);
  const signal = externalSignal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([externalSignal, controller.signal])
    : controller.signal;
  try {
    const response = await fetch(url, { signal });
    const payload = (await response.json().catch(() => null)) as StreamPage<Item> | null;
    if (!response.ok) return typeof payload?.error === "string" && payload.error ? payload.error : fallbackError;
    if (payload === null || !Array.isArray(payload.items) || typeof payload.hasMore !== "boolean") return fallbackError;
    return payload;
  } catch {
    return fallbackError;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

type StreamFeedOptions<Item, Extra> = {
  /** 加载更多的分页接口。 */
  apiPath: string;
  /** 每次加载更多的条数。 */
  pageSize: number;
  /** 加载失败时的兜底提示。 */
  loadErrorMessage: string;
  initialHasMore: boolean;
  initialItems: Item[];
  /** 筛选流首次由 API 加载时，用服务端已知的首条 ID 校验快照。 */
  snapshotHeadId?: string;
  snapshot: StreamSnapshotAdapter<Item, Extra>;
  /** 快照里除 items/hasMore 外还要保存的字段（如每日动态的筛选状态），每次写快照时取最新值。 */
  snapshotExtra?: () => Extra;
  /** 快照恢复时除 items/hasMore 外需要还原的组件状态。 */
  onSnapshotRestore?: (snapshot: StreamSnapshotState<Item, Extra> & { savedAt: number }) => void;
  storageKey?: string;
};

/**
 * 流式列表的公共机制：无限滚动加载更多（按 id 去重）、滚动位置跟踪，
 * 以及「详情页返回还原」的会话快照（写入门闩 + 一次性恢复 + 闲时合并写与卸载兜底写）。
 * 组件只保留各自的渲染逻辑。
 */
export function useStreamFeed<
  Item extends { id: string },
  Extra extends object = Record<never, never>,
  Element extends HTMLElement = HTMLElement,
>({
  apiPath,
  pageSize,
  loadErrorMessage,
  initialHasMore,
  initialItems,
  snapshotHeadId,
  snapshot,
  snapshotExtra,
  onSnapshotRestore,
  storageKey,
}: StreamFeedOptions<Item, Extra>) {
  const [items, setItems] = useState(initialItems);
  const [appendStart, setAppendStart] = useState(initialItems.length);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // restored 是一次性开关——恢复后的重渲染提交完成、DOM 行数齐全后再落滚动位置。
  const [restored, setRestored] = useState(false);
  const streamRef = useRef<Element>(null);
  // 服务端分页接口要求 offset 对齐步长；按已请求页步进原始游标，避免实时流增量去重缩减 items.length 后发出非步长 offset。
  const nextOffsetRef = useRef(Math.floor(initialItems.length / pageSize) * pageSize);
  const scrollTopRef = useRef(0);
  const restoreScrollTopRef = useRef(0);
  // 快照写入门闩：挂载提交期间（含 StrictMode 重放、dev 下的重挂载）禁止写快照——
  // 否则恢复读取之前，初始 SSR 状态会先把有效快照覆盖掉。挂载落定后由宏任务开门。
  const writesEnabledRef = useRef(false);
  const latestRef = useRef({ hasMore, items });
  const extraRef = useRef(snapshotExtra);
  const cancelScheduledWriteRef = useRef<(() => void) | null>(null);
  const inflightAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    extraRef.current = snapshotExtra;
  }, [snapshotExtra]);

  // 仅挂载时执行：首渲染仍用 SSR 数据（无水合不一致），layout effect 里的
  // setState 会在绘制前同步重渲染，访客看不到从初始条数跳回完整列表的过程。
  useLayoutEffect(() => {
    const enableWrites = window.setTimeout(() => {
      writesEnabledRef.current = true;
    }, 0);
    const feedSnapshot = snapshot.read(snapshotHeadId ?? initialItems[0]?.id, storageKey);
    if (feedSnapshot) {
      restoreScrollTopRef.current = feedSnapshot.scrollTop;
      scrollTopRef.current = feedSnapshot.scrollTop;
      nextOffsetRef.current = Math.floor(feedSnapshot.items.length / pageSize) * pageSize;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 恢复 sessionStorage 快照只能在挂载后做，layout effect 保证绘制前完成
      setItems(feedSnapshot.items);
      setHasMore(feedSnapshot.hasMore);
      // 恢复的行全部视为非追加行，不重播入场阶梯。
      setAppendStart(feedSnapshot.items.length);
      onSnapshotRestore?.(feedSnapshot);
      setRestored(true);
    }
    return () => window.clearTimeout(enableWrites);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时尝试恢复一次
  }, []);

  // 恢复后的重渲染提交完成、DOM 行数齐全后，落滚动位置。
  useLayoutEffect(() => {
    if (!restored) return;
    const stream = streamRef.current;
    if (!stream) return;
    getCurationScrollTarget(stream).scrollTo({ behavior: "auto", top: restoreScrollTopRef.current });
  }, [restored]);

  // 跟踪滚动位置（rAF 节流的被动监听）；桌面端滚动容器是 .curation-home__feed，
  // 移动端是 window，统一经 getCurationScrollTarget 取值。
  useEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const target = getCurationScrollTarget(stream);
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        scrollTopRef.current = target instanceof Window ? target.scrollY : target.scrollTop;
      });
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      target.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  const flushSnapshot = useCallback(() => {
    cancelScheduledWriteRef.current?.();
    cancelScheduledWriteRef.current = null;
    if (!writesEnabledRef.current) return;
    const latest = latestRef.current;
    if (latest.items.length === 0) return;
    snapshot.write(
      snapshot.to({ ...(extraRef.current?.() ?? ({} as Extra)), ...latest, scrollTop: scrollTopRef.current }),
      storageKey,
    );
  }, [snapshot, storageKey]);

  // 分页变化时推迟到空闲帧合并序列化，避免连续追加 400 条时同步 JSON.stringify 阻塞滚动与绘制。
  useEffect(() => {
    latestRef.current = { hasMore, items };
    if (!writesEnabledRef.current || items.length === 0) return;
    cancelScheduledWriteRef.current?.();
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(() => flushSnapshot(), { timeout: 1_000 });
      cancelScheduledWriteRef.current = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(() => flushSnapshot(), 120);
      cancelScheduledWriteRef.current = () => window.clearTimeout(id);
    }
  }, [flushSnapshot, hasMore, items]);

  // 页面切后台、离开或路由卸载（点进详情）时同步落盘最终状态与最新 scrollTop。
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushSnapshot();
    };
    window.addEventListener("pagehide", flushSnapshot);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flushSnapshot);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      inflightAbortRef.current?.abort();
      flushSnapshot();
    };
  }, [flushSnapshot]);

  const loadMore = useCallback(async () => {
    if (isLoading || !hasMore) return;

    const offset = nextOffsetRef.current;
    const controller = new AbortController();
    inflightAbortRef.current = controller;
    setIsLoading(true);
    setLoadError(null);
    setAppendStart(items.length);
    try {
      const page = await requestStreamPage<Item>(
        `${apiPath}${apiPath.includes("?") ? "&" : "?"}offset=${offset}&limit=${pageSize}`,
        loadErrorMessage,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (typeof page === "string") {
        setLoadError(page);
        return;
      }
      nextOffsetRef.current = offset + pageSize;
      setItems((currentItems) => {
        const knownIds = new Set(currentItems.map((item) => item.id));
        return [...currentItems, ...page.items.filter((item) => !knownIds.has(item.id))];
      });
      setHasMore(page.hasMore);
    } finally {
      if (inflightAbortRef.current === controller) inflightAbortRef.current = null;
      if (!controller.signal.aborted) setIsLoading(false);
    }
  }, [apiPath, hasMore, isLoading, items.length, loadErrorMessage, pageSize]);

  // 无限滚动：哨兵进入视口（或初始未填满滚动容器）时加载下一页。
  // 失败后暂停自动加载（否则对快速失败的上游形成紧密重试循环），
  // 只保留显式的重试入口，点击重试清除 loadError 后自动恢复。
  useEffect(() => {
    const stream = streamRef.current;
    if (!hasMore || loadError || !stream) return;

    return observeCurationScrollEnd(stream, () => void loadMore());
  }, [hasMore, loadError, loadMore]);

  return { appendStart, hasMore, isLoading, items, loadError, loadMore, streamRef };
}

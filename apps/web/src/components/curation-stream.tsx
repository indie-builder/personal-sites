"use client";

/*
 * 每日关注 · 剪报簿（方向契约，种子 8999beeb）
 * THESIS: 每条目把判断（题名+解析）与证据（原推剪报摘录+附件登记+标签）贴在同一行登记簿里，拒绝"链接列表"式信息流。
 * OWN-WORLD: 沿用全站单色黑白灰与 1px 细线登记栏；剪报只用 1px 左引线与降调灰阶区分"原文声音"，不新增颜色、容器或阴影。
 * STORY: 访客在列表里同时读到他赞了什么与他怎么判断；进详情后原推以样张贴片完整呈现，读完解析顺势翻向相邻剪报。
 * FIRST VIEWPORT: 刊头下第一行即是完整样张——左列登记（收录日期/作者/附件），右列判断标题、解析、剪报摘录、标签行。
 * FORM: 剪报样张（dealt #3；dealt #6 作者回廊、#5 月度合订因削弱判断流主角而落选；auto 模式下代用户锁定）。
 * FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, and DESIGN.md.
 */

import { Link, useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { formatCurationDate } from "@/lib/curation-format";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import type { CurationListItem } from "@/lib/curation-types";
import { useReadIdSet, useStreamDensity } from "@/components/reading-state";
import relatedStyles from "@/components/related-clippings.module.css";
import uxStyles from "@/components/reading-ux.module.css";
import { useMediaQuery } from "@/components/use-media-query";
import { useStreamDate } from "@/components/use-stream-date";

import { staggerDelay } from "./motion-tokens";
import { curationStreamSnapshot } from "./stream-snapshot";
import { useStreamFeed } from "./use-stream-feed";
import { getCurationScrollTarget } from "./curation-scroll";
import { CurationStreamItem } from "./curation-stream-item";
import { StreamFilterMenu } from "./stream-filter-menu";
import { StreamLoadStatus } from "./stream-skeleton";

const TAG_STORAGE_KEY = "curation-active-tag";

/** 带标签筛选的剪报流：每日关注与提示词栏目共用；提示词落在 URL，每日关注同步会话存储以便返回详情后还原且不触发额外路由滚顶。 */
export function TaggedCurationStream({ initialHasMore, initialItems, initialMonth = null, initialTag = null, section = "curation", tags }: {
  initialHasMore: boolean;
  initialItems: CurationListItem[];
  initialMonth?: string | null;
  initialTag?: string | null;
  section?: "curation" | "prompts";
  tags: { tag: string; count: number; headId: string }[];
}) {
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const navigate = useNavigate();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const promptsSection = section === "prompts";
  const activeMonth = promptsSection ? null : initialMonth;
  const [storedTag, setStoredTag] = useState<string | null>(initialTag);
  useLayoutEffect(() => {
    if (promptsSection) return;
    if (initialTag) {
      try {
        window.sessionStorage.setItem(TAG_STORAGE_KEY, initialTag);
      } catch { /* 隐私模式下仍可正常筛选。 */ }
      // eslint-disable-next-line react-hooks/set-state-in-effect -- URL 带入标签时同步会话存储与本地筛选态
      setStoredTag(initialTag);
      return;
    }
    try {
      const saved = window.sessionStorage.getItem(TAG_STORAGE_KEY);
      if (tags.some(({ tag }) => tag === saved)) {
        setStoredTag(saved);
      }
    } catch { /* 隐私模式下仍可正常筛选。 */ }
  }, [initialTag, promptsSection, tags]);

  const activeTag = promptsSection ? initialTag : storedTag;
  const sectionLabel = promptsSection ? "提示词" : "每日关注";
  const selectTag = (value: string, viaKeyboard = false) => {
    const next = value === "all" ? null : value;
    if (next === activeTag) return;
    if (promptsSection) {
      void navigate({ search: next ? { tag: next } : {}, to: "/prompts" });
    } else if (activeMonth) {
      try {
        if (next) window.sessionStorage.setItem(TAG_STORAGE_KEY, next);
        else window.sessionStorage.removeItem(TAG_STORAGE_KEY);
      } catch { /* 会话存储只用于返回时恢复选择。 */ }
      void navigate({
        search: {
          ...(next ? { tag: next } : {}),
          month: activeMonth,
        },
        to: "/curation",
      });
    } else {
      setStoredTag(next);
      try {
        if (next) window.sessionStorage.setItem(TAG_STORAGE_KEY, next);
        else window.sessionStorage.removeItem(TAG_STORAGE_KEY);
      } catch { /* 会话存储只用于返回时恢复选择。 */ }
      if (window.location.search) {
        window.history.replaceState(null, "", next ? `/curation?tag=${encodeURIComponent(next)}` : "/curation");
      }
    }
    // 键盘切换（event.detail === 0 约定）与 reduced-motion 一样即时回顶：html 的全局
    // scroll-behavior:smooth 会接管 behavior:"auto"，必须显式 "instant" 才真正立即到位。
    if (wrapperRef.current) getCurationScrollTarget(wrapperRef.current).scrollTo({ behavior: reduceMotion || viaKeyboard ? "instant" : "smooth", top: 0 });
  };
  const selected = tags.find(({ tag }) => tag === activeTag);
  const filter = (
    <>
      {activeMonth ? (
        <Link
          aria-label={`清除月份筛选 ${activeMonth}`}
          className={relatedStyles.monthChip}
          search={activeTag ? { tag: activeTag } : {}}
          to="/curation"
        >
          <span>{activeMonth}</span>
          <span aria-hidden="true">×</span>
        </Link>
      ) : null}
      <StreamFilterMenu
        ariaLabel={`筛选${sectionLabel}：${activeTag ?? "全部主题"}`}
        triggerLabel={activeTag ?? "全部主题"}
        value={activeTag ?? "all"}
        options={[{ value: "all", label: "全部主题" }, ...tags.map(({ tag, count }) => ({ value: tag, label: `${tag} · ${count}` }))]}
        onSelect={selectTag}
        menuClassName="curation-category-menu"
      />
    </>
  );
  const baseApiPath = promptsSection ? "/api/prompts" : "/api/curation";
  const apiParams = new URLSearchParams();
  if (activeTag) apiParams.set("tag", activeTag);
  if (activeMonth) apiParams.set("month", activeMonth);
  const apiPath = apiParams.size > 0 ? `${baseApiPath}?${apiParams.toString()}` : baseApiPath;
  const remoteFilter = !promptsSection && activeTag !== null && activeTag !== initialTag;

  return <div ref={wrapperRef}>
    <CurationStream
      apiPath={apiPath}
      detailSection={section}
      emptyLabel={promptsSection ? "这个主题暂无已发布提示词。" : activeMonth ? `${activeMonth} 暂无匹配的已发布内容。` : "这个主题暂无已发布内容。"}
      filter={filter}
      initialHasMore={remoteFilter ? true : initialHasMore}
      initialItems={remoteFilter ? [] : initialItems}
      key={`${activeTag ?? "all"}|${activeMonth ?? ""}`}
      loadedAllLabel={promptsSection ? "已加载全部提示词" : undefined}
      sectionLabel={sectionLabel}
      snapshotHeadId={selected?.headId}
      snapshotKey={promptsSection
        ? activeTag ? `prompts-stream-tag-${activeTag}-v1` : "prompts-stream-v1"
        : activeTag || activeMonth ? `curation-stream-${activeTag ?? "all"}-${activeMonth ?? "all"}-v1` : undefined}
    />
  </div>;
}

function CurationDateToolbar({
  density,
  filter,
  items,
  onToggleDensity,
  onToggleUnreadOnly,
  sectionLabel,
  unreadOnly,
  wrapperRef,
}: {
  density: "specimen" | "compact";
  filter?: ReactNode;
  items: CurationListItem[];
  onToggleDensity: () => void;
  onToggleUnreadOnly: () => void;
  sectionLabel: string;
  unreadOnly: boolean;
  wrapperRef: RefObject<HTMLDivElement | null>;
}) {
  const visibleDay = useStreamDate(wrapperRef, items);
  const currentDate = visibleDay ?? (items[0] ? formatCurationDate(items[0]) : null);
  return (
    <div className="stream-date-toolbar">
      <span className="curation-stream__date">{currentDate ?? sectionLabel}</span>
      <div className={uxStyles.streamToolbarMeta}>
        <button
          aria-pressed={density === "compact"}
          className={uxStyles.toolbarToggle}
          onClick={onToggleDensity}
          type="button"
        >
          {density === "compact" ? "目录" : "样张"}
        </button>
        <button
          aria-pressed={unreadOnly}
          className={uxStyles.toolbarToggle}
          onClick={onToggleUnreadOnly}
          type="button"
        >
          仅未读
        </button>
        {filter}
      </div>
    </div>
  );
}

export function CurationStream({
  apiPath,
  emptyLabel = "暂无已发布的策展条目。",
  initialHasMore,
  initialItems,
  filter,
  snapshotHeadId,
  snapshotKey,
  /** 加载失败且拿不到服务端文案时的兜底提示；design/douyin 板块传各自板块名。 */
  loadErrorMessage = "暂时无法加载更多策展内容。",
  /** 全部加载完成的收尾文案，同样随板块传入。 */
  loadedAllLabel = "已加载全部策展内容",
  /** 详情链接所属板块；设计收藏另有 variant="design" 的整行布局。 */
  detailSection = "curation",
  /** 无日期时的工具栏兜底文案，随板块传入。 */
  sectionLabel = "每日关注",
  /** 设计收藏在列表内直接呈现可播放视频，详情入口缩为标题链接以避免嵌套交互。 */
  variant = "default",
}: {
  apiPath: string;
  emptyLabel?: string;
  initialHasMore: boolean;
  initialItems: CurationListItem[];
  filter?: ReactNode;
  snapshotHeadId?: string;
  /** 会话快照的 sessionStorage key；两个板块各自独立，互不覆盖。 */
  snapshotKey?: string;
  loadErrorMessage?: string;
  loadedAllLabel?: string;
  detailSection?: "curation" | "prompts";
  sectionLabel?: string;
  variant?: "default" | "design";
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const readIds = useReadIdSet();
  const [density, setDensity] = useStreamDensity();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const { appendStart, hasMore, isLoading, items, loadError, loadMore, streamRef } = useStreamFeed<
    CurationListItem,
    Record<never, never>,
    HTMLOListElement
  >({
    apiPath,
    pageSize: CURATION_PAGE_SIZE,
    loadErrorMessage,
    initialHasMore,
    initialItems,
    snapshotHeadId,
    snapshot: curationStreamSnapshot,
    storageKey: snapshotKey,
  });
  const visibleItems = useMemo(
    () => (unreadOnly ? items.filter((item) => !readIds.has(item.id)) : items),
    [items, readIds, unreadOnly],
  );

  return (
    <div ref={wrapperRef}>
      <CurationDateToolbar
        density={density}
        filter={filter}
        items={visibleItems}
        onToggleDensity={() => setDensity(density === "compact" ? "specimen" : "compact")}
        onToggleUnreadOnly={() => setUnreadOnly((value) => !value)}
        sectionLabel={sectionLabel}
        unreadOnly={unreadOnly}
        wrapperRef={wrapperRef}
      />
      <ol
        className={density === "compact" ? `curation-home__stream ${uxStyles.compactList}` : "curation-home__stream"}
        data-density={density}
        ref={streamRef}
      >
        {visibleItems.map((item, index) => {
          const isAppended = index >= appendStart;
          // 首屏条目随 SSR 静态输出；只有无限滚动追加的条目播放入场阶梯动画。
          return (
            <CurationStreamItem
              animateMount={isAppended && !reduceMotion}
              detailSection={detailSection}
              isRead={readIds.has(item.id)}
              item={item}
              key={item.id}
              mountDelay={isAppended ? staggerDelay(index - appendStart) : 0}
              variant={variant}
            />
          );
        })}
        <li aria-live="polite" className="curation-home__stream-status">
          <StreamLoadStatus isLoading={isLoading} loadError={loadError} loadMore={loadMore} />
          {!hasMore && !loadError ? (
            <span>
              {visibleItems.length === 0
                ? unreadOnly && items.length > 0 ? "当前已加载条目均已读。" : emptyLabel
                : loadedAllLabel}
            </span>
          ) : null}
        </li>
      </ol>
    </div>
  );
}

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
import { memo, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { formatCurationClip, formatCurationDate } from "@/lib/curation-format";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import type { CurationListItem } from "@/lib/curation-types";
import { XVideoPlayer } from "@/components/x-video-player";
import { CopyPromptButton } from "@/components/copy-prompt-button";
import { useMediaQuery } from "@/components/use-media-query";
import { useStreamDate } from "@/components/use-stream-date";

import { STREAM_EASE_CSS, STREAM_REVEAL_DURATION, STREAM_REVEAL_Y, staggerDelay } from "./motion-tokens";
import { curationStreamSnapshot } from "./stream-snapshot";
import { useStreamFeed } from "./use-stream-feed";
import { getCurationScrollTarget } from "./curation-scroll";
import { StreamFilterMenu } from "./stream-filter-menu";
import { StreamLoadStatus } from "./stream-skeleton";

const TAG_STORAGE_KEY = "curation-active-tag";
const PROMPT_CLIP_LIMIT = 600;

/** 带标签筛选的剪报流：每日关注与提示词栏目共用；提示词的选中标签落在 URL，便于详情点标签回到同类内容。 */
export function TaggedCurationStream({ initialHasMore, initialItems, initialTag = null, section = "curation", tags }: {
  initialHasMore: boolean;
  initialItems: CurationListItem[];
  initialTag?: string | null;
  section?: "curation" | "prompts";
  tags: { tag: string; count: number; headId: string }[];
}) {
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const navigate = useNavigate();
  const [storedTag, setStoredTag] = useState<string | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const promptsSection = section === "prompts";
  useLayoutEffect(() => {
    if (promptsSection) return;
    try {
      const saved = window.sessionStorage.getItem(TAG_STORAGE_KEY);
      if (tags.some(({ tag }) => tag === saved)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- 水合后恢复筛选，保持 SSR 首屏一致
        setStoredTag(saved);
      }
    } catch { /* 隐私模式下仍可正常筛选。 */ }
  }, [tags, promptsSection]);

  const activeTag = promptsSection ? initialTag : storedTag;
  const sectionLabel = promptsSection ? "提示词" : "每日关注";
  const selectTag = (value: string, viaKeyboard = false) => {
    const next = value === "all" ? null : value;
    if (next === activeTag) return;
    if (promptsSection) {
      void navigate({ search: next ? { tag: next } : {}, to: "/prompts" });
    } else {
      setStoredTag(next);
      try {
        if (next) window.sessionStorage.setItem(TAG_STORAGE_KEY, next);
        else window.sessionStorage.removeItem(TAG_STORAGE_KEY);
      } catch { /* 会话存储只用于返回时恢复选择。 */ }
    }
    // 键盘切换（event.detail === 0 约定）与 reduced-motion 一样即时回顶：html 的全局
    // scroll-behavior:smooth 会接管 behavior:"auto"，必须显式 "instant" 才真正立即到位。
    if (wrapperRef.current) getCurationScrollTarget(wrapperRef.current).scrollTo({ behavior: reduceMotion || viaKeyboard ? "instant" : "smooth", top: 0 });
  };
  const selected = tags.find(({ tag }) => tag === activeTag);
  const filter = <StreamFilterMenu
    ariaLabel={`筛选${sectionLabel}：${activeTag ?? "全部主题"}`}
    triggerLabel={activeTag ?? "全部主题"}
    value={activeTag ?? "all"}
    options={[{ value: "all", label: "全部主题" }, ...tags.map(({ tag, count }) => ({ value: tag, label: `${tag} · ${count}` }))]}
    onSelect={selectTag}
    menuClassName="curation-category-menu"
  />;
  // 提示词的筛选在 URL 上，loader 已按 tag 取好首屏；每日关注的筛选在会话内，切换时由 API 重新取。
  const apiPath = promptsSection ? "/api/prompts" : "/api/curation";
  const remoteFilter = !promptsSection && activeTag !== null;

  return <div ref={wrapperRef}>
    <CurationStream
      apiPath={activeTag ? `${apiPath}?tag=${encodeURIComponent(activeTag)}` : apiPath}
      detailSection={section}
      emptyLabel={promptsSection ? "这个主题暂无已发布提示词。" : "这个主题暂无已发布内容。"}
      filter={filter}
      initialHasMore={remoteFilter ? true : initialHasMore}
      initialItems={remoteFilter ? [] : initialItems}
      key={activeTag ?? "all"}
      loadedAllLabel={promptsSection ? "已加载全部提示词" : undefined}
      sectionLabel={sectionLabel}
      snapshotHeadId={selected?.headId}
      snapshotKey={promptsSection
        ? activeTag ? `prompts-stream-tag-${activeTag}-v1` : "prompts-stream-v1"
        : activeTag ? `curation-stream-tag-${activeTag}-v1` : undefined}
    />
  </div>;
}

function CurationDateToolbar({
  filter,
  items,
  sectionLabel,
  wrapperRef,
}: {
  filter?: ReactNode;
  items: CurationListItem[];
  sectionLabel: string;
  wrapperRef: RefObject<HTMLDivElement | null>;
}) {
  const visibleDay = useStreamDate(wrapperRef, items);
  const currentDate = visibleDay ?? (items[0] ? formatCurationDate(items[0]) : null);
  if (!currentDate && !filter) return null;
  return (
    <div className="stream-date-toolbar">
      <span className="curation-stream__date">{currentDate ?? sectionLabel}</span>
      {filter}
    </div>
  );
}

const CurationStreamItem = memo(function CurationStreamItem({
  animateMount,
  detailSection,
  item,
  mountDelay,
  variant,
}: {
  animateMount: boolean;
  detailSection: "curation" | "prompts";
  item: CurationListItem;
  mountDelay: number;
  variant: "default" | "design";
}) {
  const rowRef = useRef<HTMLLIElement>(null);

  useLayoutEffect(() => {
    if (!animateMount) return;
    const element = rowRef.current;
    if (!element || typeof element.animate !== "function") return;
    const animation = element.animate(
      [
        { opacity: 0, transform: `translateY(${STREAM_REVEAL_Y}rem)` },
        { opacity: 1, transform: "translateY(0)" },
      ],
      {
        delay: mountDelay * 1_000,
        duration: STREAM_REVEAL_DURATION * 1_000,
        easing: STREAM_EASE_CSS,
        fill: "backwards",
      },
    );
    return () => animation.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 入场阶梯只在首次挂载时播放一次
  }, []);

  const playableMedia = variant === "design" ? item.media.filter((media) => media.videoUrl) : [];
  const formattedDate = formatCurationDate(item);

  return (
    <li data-stream-date={formattedDate} ref={rowRef}>
      {variant === "design" ? (
        <article className="design-curation__entry">
          <div className="curation-home__stream-meta">
            <time dateTime={item.collectedAt ?? item.publishedAt ?? undefined}>{formattedDate}</time>
            <span>{`X · @${item.author.handle}`}</span>
            {item.design?.categories.length ? <span>{item.design.categories.join(" · ")}</span> : null}
          </div>
          <div className="curation-home__stream-copy">
            <h3>
              <Link data-content-id={item.id} params={{ id: item.id }} preload="intent" to="/design/$id">{item.title}</Link>
            </h3>
            <p>{item.summary}</p>
            {playableMedia.length > 0 ? (
              <div className="design-curation__media">
                {playableMedia.map((media) => (
                  <XVideoPlayer
                    compact
                    isAnimatedGif={media.type === "animated_gif"}
                    itemTitle={item.title}
                    key={media.videoUrl}
                    poster={media.previewUrl ?? media.url}
                    tweetUrl={item.source.url}
                    videoUrl={media.videoUrl!}
                  />
                ))}
              </div>
            ) : null}
            <StreamClipAndTags item={item} />
          </div>
        </article>
      ) : detailSection === "prompts" ? (
        <PromptStreamEntry item={item} />
      ) : (
        <Link data-content-id={item.id} params={{ id: item.id }} preload="intent" to="/curation/$id">
          <div className="curation-home__stream-meta">
            <time dateTime={item.collectedAt ?? item.publishedAt ?? undefined}>{formattedDate}</time>
            <span>{item.source.platform === "x" ? `X · @${item.author.handle}` : `抖音 · ${item.author.name}`}</span>
            {item.attachments.length > 0 ? <span>{item.attachments.join(" · ")}</span> : null}
          </div>
          <div className="curation-home__stream-copy">
            <h3>{item.title}</h3>
            <p>{item.summary}</p>
            <StreamClipAndTags item={item} />
          </div>
        </Link>
      )}
    </li>
  );
}, (prev, next) =>
  prev.item === next.item
  && prev.variant === next.variant
  && prev.detailSection === next.detailSection,
);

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

  return (
    <div ref={wrapperRef}>
      <CurationDateToolbar filter={filter} items={items} sectionLabel={sectionLabel} wrapperRef={wrapperRef} />
      <ol className="curation-home__stream" ref={streamRef}>
        {items.map((item, index) => {
          const isAppended = index >= appendStart;
          // 首屏条目随 SSR 静态输出；只有无限滚动追加的条目播放入场阶梯动画。
          return (
            <CurationStreamItem
              animateMount={isAppended && !reduceMotion}
              detailSection={detailSection}
              item={item}
              key={item.id}
              mountDelay={isAppended ? staggerDelay(index - appendStart) : 0}
              variant={variant}
            />
          );
        })}
        <li aria-live="polite" className="curation-home__stream-status">
          <StreamLoadStatus isLoading={isLoading} loadError={loadError} loadMore={loadMore} />
          {!hasMore && !loadError ? <span>{items.length === 0 ? emptyLabel : loadedAllLabel}</span> : null}
        </li>
      </ol>
    </div>
  );
}

/** 两种列表变体共用的剪报摘录 + 标签行；判断正文之外的原声音登记。 */
function StreamClipAndTags({ item }: { item: CurationListItem }) {
  return <>
    {item.text.trim() ? (
      <blockquote className="curation-home__stream-clip">
        <p>{formatCurationClip(item.text)}</p>
      </blockquote>
    ) : null}
    {item.tags.length > 0 ? <p className="curation-home__stream-tags">{item.tags.join(" · ")}</p> : null}
  </>;
}

/**
 * 提示词条目是「摘录」，不是「判断」：正文本身是主角，效果图前置，并可就地复制。
 * 解析只留一句用途说明，详情仍是完整解析与追评。
 */
function PromptStreamEntry({ item }: { item: CurationListItem }) {
  const photos = item.media.filter((media) => media.type === "photo").slice(0, 3);
  const clip = item.text.trim();
  // 中位长度约 300 字，长条目折叠到 12 行，避免单条霸屏；复制始终是全文。
  const collapsible = clip.length > PROMPT_CLIP_LIMIT;
  const [expanded, setExpanded] = useState(false);
  return (
    <article className="prompt-entry">
      <div className="curation-home__stream-meta">
        <time dateTime={item.collectedAt ?? item.publishedAt ?? undefined}>{formatCurationDate(item)}</time>
        <span>{`X · @${item.author.handle}`}</span>
        {item.attachments.length > 0 ? <span>{item.attachments.join(" · ")}</span> : null}
      </div>
      <div className="curation-home__stream-copy">
        <h3>
          <Link data-content-id={item.id} params={{ id: item.id }} preload="intent" to="/prompts/$id">{item.title}</Link>
        </h3>
        <p className="prompt-entry__summary">{item.summary}</p>
        {clip ? (
          <div className="prompt-entry__prompt">
            <pre data-collapsed={collapsible && !expanded ? "true" : undefined}>{clip}</pre>
            {collapsible ? (
              <button
                aria-expanded={expanded}
                className="prompt-copy"
                onClick={() => setExpanded((value) => !value)}
                type="button"
              >
                {expanded ? "收起" : "展开全部"}
              </button>
            ) : null}
            <CopyPromptButton text={clip} />
          </div>
        ) : null}
        {photos.length > 0 ? (
          <div className="prompt-entry__media">
            {photos.map((media) => (
              <a href={media.url} key={media.url} rel="noreferrer noopener" target="_blank">
                {/* eslint-disable-next-line @next/next/no-img-element -- 外部推文媒体直链 */}
                <img
                  alt={`${item.title} 的效果图`}
                  height={media.height ?? undefined}
                  loading="lazy"
                  src={media.url}
                  width={media.width ?? undefined}
                />
              </a>
            ))}
          </div>
        ) : null}
        {item.tags.length > 0 ? <p className="curation-home__stream-tags">{item.tags.join(" · ")}</p> : null}
      </div>
    </article>
  );
}

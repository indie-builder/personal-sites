"use client";

import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";

import { formatCurationClip, formatCurationDate } from "@/lib/curation-format";
import type { CurationListItem } from "@/lib/curation-types";
import { XVideoPlayer } from "@/components/x-video-player";
import { CopyPromptButton } from "@/components/copy-prompt-button";
import { isPlainPrimaryClick, openMediaLightbox } from "@/components/media-lightbox";
import relatedStyles from "@/components/related-clippings.module.css";
import uxStyles from "@/components/reading-ux.module.css";

import { STREAM_EASE_CSS, STREAM_REVEAL_DURATION, STREAM_REVEAL_Y } from "./motion-tokens";

const PROMPT_CLIP_LIMIT = 600;

export const CurationStreamItem = memo(function CurationStreamItem({
  animateMount,
  detailSection,
  isRead,
  item,
  mountDelay,
  variant,
}: {
  animateMount: boolean;
  detailSection: "curation" | "prompts";
  isRead: boolean;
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
  const designPhotos = variant === "design" ? item.media.filter((media) => media.type === "photo").slice(0, 3) : [];
  const designGallery = designPhotos.map((media, idx) => ({
    alt: `${item.title} 的配图 ${idx + 1}`,
    height: media.height,
    url: media.url,
    width: media.width,
  }));
  const formattedDate = formatCurationDate(item);

  return (
    <li
      className={isRead ? uxStyles.readEntry : undefined}
      data-read={isRead ? "true" : undefined}
      data-stream-date={formattedDate}
      ref={rowRef}
    >
      {variant === "design" ? (
        <article className="design-curation__entry" data-stream-item={item.id}>
          <div className="curation-home__stream-meta">
            <time dateTime={item.collectedAt ?? item.publishedAt ?? undefined}>{formattedDate}</time>
            <span>{`X · @${item.author.handle}`}</span>
            {item.design?.categories.length ? <span>{item.design.categories.join(" · ")}</span> : null}
          </div>
          <div className="curation-home__stream-copy">
            <h3>
              <Link data-content-id={item.id} params={{ id: item.id }} preload="intent" to="/design/$id">
                {item.title}
                <ArrowRight aria-hidden="true" className="stream-entry__arrow" />
              </Link>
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
            {designPhotos.length > 0 ? (
              <div className={relatedStyles.designPhotoStrip}>
                {designPhotos.map((media, photoIndex) => (
                  <a
                    className={relatedStyles.designPhotoLink}
                    href={media.url}
                    key={media.url}
                    onClick={(event) => {
                      if (!isPlainPrimaryClick(event)) return;
                      event.preventDefault();
                      openMediaLightbox(designGallery, photoIndex);
                    }}
                    rel="noreferrer noopener"
                    target="_blank"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- 外部推文媒体直链 */}
                    <img
                      alt={designGallery[photoIndex]?.alt ?? item.title}
                      height={media.height ?? undefined}
                      loading="lazy"
                      src={media.url}
                      width={media.width ?? undefined}
                    />
                  </a>
                ))}
              </div>
            ) : null}
            <StreamClipAndTags item={item} />
          </div>
        </article>
      ) : detailSection === "prompts" ? (
        <PromptStreamEntry item={item} />
      ) : (
        <Link data-content-id={item.id} data-stream-item={item.id} params={{ id: item.id }} preload="intent" to="/curation/$id">
          <div className="curation-home__stream-meta">
            <time dateTime={item.collectedAt ?? item.publishedAt ?? undefined}>{formattedDate}</time>
            <span>{item.source.platform === "x" ? `X · @${item.author.handle}` : `抖音 · ${item.author.name}`}</span>
            {item.attachments.length > 0 ? <span>{item.attachments.join(" · ")}</span> : null}
          </div>
          <div className="curation-home__stream-copy">
            <h3>
              {item.title}
              <ArrowRight aria-hidden="true" className="stream-entry__arrow" />
            </h3>
            <p>{item.summary}</p>
            <StreamClipAndTags item={item} />
          </div>
        </Link>
      )}
    </li>
  );
}, (prev, next) =>
  prev.item === next.item
  && prev.isRead === next.isRead
  && prev.variant === next.variant
  && prev.detailSection === next.detailSection,
);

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
    <article className="prompt-entry" data-stream-item={item.id}>
      <div className="curation-home__stream-meta">
        <time dateTime={item.collectedAt ?? item.publishedAt ?? undefined}>{formatCurationDate(item)}</time>
        <span>{`X · @${item.author.handle}`}</span>
        {item.attachments.length > 0 ? <span>{item.attachments.join(" · ")}</span> : null}
      </div>
      <div className="curation-home__stream-copy">
        <h3>
          <Link data-content-id={item.id} params={{ id: item.id }} preload="intent" to="/prompts/$id">
            {item.title}
            <ArrowRight aria-hidden="true" className="stream-entry__arrow" />
          </Link>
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
            {photos.map((media, photoIndex) => {
              const gallery = photos.map((photo) => ({
                alt: `${item.title} 的效果图`,
                height: photo.height,
                url: photo.url,
                width: photo.width,
              }));
              return (
                <a
                  href={media.url}
                  key={media.url}
                  onClick={(event) => {
                    if (!isPlainPrimaryClick(event)) return;
                    event.preventDefault();
                    openMediaLightbox(gallery, photoIndex);
                  }}
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- 外部推文媒体直链 */}
                  <img
                    alt={`${item.title} 的效果图`}
                    height={media.height ?? undefined}
                    loading="lazy"
                    src={media.url}
                    width={media.width ?? undefined}
                  />
                </a>
              );
            })}
          </div>
        ) : null}
        {item.tags.length > 0 ? <p className="curation-home__stream-tags">{item.tags.join(" · ")}</p> : null}
      </div>
    </article>
  );
}

import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Play } from "lucide-react";
import { useEffect } from "react";

import { ArticleMarkdown } from "@/components/article-markdown";
import {
  getCurationEntrySection,
  type CurationEntryContext,
  type CurationEntryData,
} from "@/components/curation-entry-head";
import { CopyMarkdownButton } from "@/components/copy-markdown-button";
import { isPlainPrimaryClick, openMediaLightbox } from "@/components/media-lightbox";
import { DetailPage, DetailTopbar } from "@/components/page-shell";
import { PromptWorkbench } from "@/components/prompt-workbench";
import { SaveToShelfButton } from "@/components/reading-shelf-drawer";
import { markItemRead } from "@/components/reading-state";
import relatedStyles from "@/components/related-clippings.module.css";
import { AskAboutEntryButton, SelectionAskPopover } from "@/components/selection-ask-bar";
import { XAppLink } from "@/components/x-app-link";
import { XVideoPlayer } from "@/components/x-video-player";
import { formatCurationDate, formatCurationMediaAlt, formatOriginalPublicationDate } from "@/lib/curation-format";
import type { CurationItem } from "@/lib/curation-types";

/** 把原文里的 t.co 短链替换为可点击的展开后链接。 */
function linkifyText(text: string, links: CurationItem["links"]) {
  const shortToExpanded = new Map(
    links.filter((link) => link.shortUrl).map((link) => [link.shortUrl as string, link.url]),
  );
  return text.split(/(\s+)/u).map((part, index) => {
    const match = /^(https?:\/\/t\.co\/\w+)([.,;:!?）)…]*)$/u.exec(part);
    if (!match) return part;
    const [, shortUrl, suffix] = match;
    return (
      <span key={index}>
        <XAppLink href={shortToExpanded.get(shortUrl) ?? shortUrl}>{shortUrl}</XAppLink>
        {suffix}
      </span>
    );
  });
}

/** 详情页主体：板块差异全部由 context 承载（原 createCurationEntryRoute 的视图半边）。 */
export function CurationEntryView({ context, entry }: { context: CurationEntryContext; entry: CurationEntryData }) {
  const { item, neighbors } = entry;
  const promptItem = item.source.platform === "x" && item.tags.includes("提示词");
  const section = getCurationEntrySection(context, item);
  const neighborTo = context === "design" ? "/design/$id" : context === "prompts" ? "/prompts/$id" : "/curation/$id";
  const currentHref = context === "design" ? `/design/${item.id}` : context === "prompts" ? `/prompts/${item.id}` : `/curation/${item.id}`;
  const sectionName = context === "design" ? "设计收藏" : context === "prompts" ? "提示词" : item.source.platform === "douyin" ? "抖音收藏" : "每日关注";

  useEffect(() => {
    markItemRead(item.id);
  }, [item.id]);

  return (
    <DetailPage mainClassName="curation-home curation-detail curation-detail--spread">
      <article className="curation-detail__article" data-content-id={item.id}>
        <DetailTopbar
          actions={
            <>
              <CopyMarkdownButton id={item.id} type="curation" />
              <AskAboutEntryButton contextLabel={item.title} contextSnippet={item.summary || item.text} scope="daily" />
              <SaveToShelfButton
                item={{
                  date: formatCurationDate(item),
                  href: currentHref,
                  id: item.id,
                  section: sectionName,
                  summary: item.summary,
                  title: item.title,
                }}
              />
            </>
          }
          backHref={section.backHref}
          backLabel={section.backLabel}
        />

        <header className="curation-detail__header">
          <div className="curation-detail__meta">
            <time dateTime={item.collectedAt ?? item.publishedAt ?? undefined}>{formatCurationDate(item)}</time>
          </div>
          <div className="curation-detail__intro">
            <h1>{item.title}</h1>
            <p>{item.summary}</p>
          </div>
          {item.tags.length > 0 ? (
            <div className="curation-detail__tags">
              {item.tags.map((tag) => promptItem ? (
                <Link key={tag} search={tag === "提示词" ? {} : { tag }} to="/prompts"><span>{tag}</span></Link>
              ) : item.source.platform === "x" ? (
                <Link key={tag} search={{ tag }} to="/curation"><span>{tag}</span></Link>
              ) : (
                <em key={tag}>{tag}</em>
              ))}
            </div>
          ) : null}
        </header>

        <div className="curation-detail__body">
          {promptItem ? (
            <div className="curation-detail__evidence curation-detail__original">
              <h2 className="curation-detail__eyebrow">提示词工作台</h2>
              <PromptWorkbench
                media={<CurationMedia media={item.media} sourceUrl={item.source.url} title={item.title} />}
                originalText={item.text}
                quoteAuthor={item.quoteContext ? `@${item.quoteContext.author}（${item.quoteContext.authorName}）` : null}
                quoteText={item.quoteContext?.text ?? null}
                quoteTranslation={item.prompt?.quoteTranslation ?? null}
                translationText={item.prompt?.translation ?? null}
              />
            </div>
          ) : (
            <section aria-label="来源摘录" className="curation-detail__evidence curation-detail__original">
              <h2 className="curation-detail__eyebrow">来源摘录</h2>
              <figure className="curation-detail__specimen">
                <figcaption className="curation-detail__specimen-byline">
                  <strong>{item.author.name}</strong>
                  {item.source.platform === "x" ? <span>@{item.author.handle}</span> : <span>{item.source.label}</span>}
                  <time dateTime={item.publishedAt ?? undefined}>原内容发布于 {formatOriginalPublicationDate(item)}</time>
                  {item.excerptTime ? <span>摘录出现于 {item.excerptTime}</span> : null}
                </figcaption>
                <blockquote>
                  <p>{linkifyText(item.text, item.links)}</p>
                </blockquote>
                {item.quoteContext ? (
                  <blockquote className="curation-detail__quote">
                    <p>{linkifyText(item.quoteContext.text, item.links)}</p>
                    <footer>
                      — @{item.quoteContext.author}（{item.quoteContext.authorName}）的引用原文
                    </footer>
                  </blockquote>
                ) : null}
                <CurationMedia media={item.media} sourceUrl={item.source.url} title={item.title} />
              </figure>
            </section>
          )}

          <div className="curation-detail__reading">
            {!promptItem && (item.prompt?.translation || item.prompt?.quoteTranslation) ? (
              <section aria-label="中文译文" className="curation-detail__translation">
                <h2 className="curation-detail__eyebrow">中文译文</h2>
                <p className="curation-detail__translation-note">机器翻译，保留原文供核对。</p>
                {item.prompt.translation ? <p>{item.prompt.translation}</p> : null}
                {item.prompt.quoteTranslation ? <blockquote><p>{item.prompt.quoteTranslation}</p><footer>引用内容译文</footer></blockquote> : null}
              </section>
            ) : null}
            <section aria-label="深度解析">
              <h2 className="curation-detail__eyebrow">深度解析</h2>
              <ArticleMarkdown source={item.analysis} />
            </section>
          </div>
        </div>

        {item.prompt?.replies.length ? (
          <section aria-label="精选追评与案例" className="curation-detail__section curation-detail__replies curation-detail__original">
            <h2 className="curation-detail__eyebrow">精选追评与案例</h2>
            <ol>
              {item.prompt.replies.map((reply) => (
                <li key={reply.id}>
                  <div className="curation-detail__specimen-byline">
                    <strong>{reply.author.name}</strong>
                    <XAppLink href={reply.url}>@{reply.author.handle} · 查看追评 <ArrowUpRight aria-hidden="true" /></XAppLink>
                  </div>
                  <p className="curation-detail__reply-reason">{reply.reason}</p>
                  <p className="curation-detail__reply-text">{linkifyText(reply.text, [])}</p>
                  {reply.translation ? (
                    <div className="curation-detail__translation">
                      <h3 className="curation-detail__eyebrow">中文译文 · 机器翻译</h3>
                      <p>{reply.translation}</p>
                    </div>
                  ) : null}
                  <CurationMedia media={reply.media} sourceUrl={reply.url} title={`${item.title} · 追评案例`} />
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <footer aria-label="原始链接" className="curation-detail__sources">
          <h2 className="curation-detail__eyebrow">原始来源</h2>
          <ul>
            <li>
              <XAppLink href={item.source.url}>
                {item.source.label}
                {item.source.platform === "x" ? `（@${item.author.handle}）` : `（${item.author.name}）`}
                <ArrowUpRight aria-hidden="true" />
              </XAppLink>
            </li>
            {item.links.map((link) => (
              <li key={link.url}>
                <XAppLink href={link.url}>
                  {link.url}
                  <ArrowUpRight aria-hidden="true" />
                </XAppLink>
              </li>
            ))}
          </ul>
        </footer>

        {entry.related && entry.related.length > 0 ? (
          <section aria-label="延伸剪报" className={relatedStyles.relatedSection}>
            <h2 className="curation-detail__eyebrow">延伸剪报</h2>
            <ul className={relatedStyles.relatedList}>
              {entry.related.map((related) => (
                <li className={relatedStyles.relatedItem} key={related.id}>
                  <Link className={relatedStyles.relatedLink} to={related.href}>
                    <span className={relatedStyles.relatedTitle}>{related.title}</span>
                    <span className={relatedStyles.relatedMeta}>
                      <span>{related.sectionLabel}</span>
                      <span className={relatedStyles.relatedReason}>{related.reason}</span>
                      <span>{related.date}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {neighbors.newer || neighbors.older ? (
          <nav aria-label="相邻剪报" className="curation-detail__neighbors">
            {neighbors.newer ? (
              <Link data-dir="newer" data-neighbor="newer" params={{ id: neighbors.newer.id }} preload="intent" to={neighborTo}>
                <span>上一则 · 较新收录</span>
                <strong>{neighbors.newer.title}</strong>
              </Link>
            ) : null}
            {neighbors.older ? (
              <Link data-dir="older" data-neighbor="older" params={{ id: neighbors.older.id }} preload="intent" to={neighborTo}>
                <span>下一则 · 较早收录</span>
                <strong>{neighbors.older.title}</strong>
              </Link>
            ) : null}
          </nav>
        ) : null}
      </article>
      <SelectionAskPopover containerSelector=".curation-detail__article" contextLabel={item.title} scope="daily" />
    </DetailPage>
  );
}

function CurationMedia({ media, sourceUrl, title }: { media: CurationItem["media"]; sourceUrl: string; title: string }) {
  if (!media.length) return null;
  const photos = media
    .map((attachment, index) => ({
      alt: formatCurationMediaAlt(title, index, media.length),
      attachment,
      height: attachment.height,
      index,
      url: attachment.url,
      width: attachment.width,
    }))
    .filter((item) => item.attachment.type === "photo");
  return <div className="curation-detail__media">
    {media.map((attachment, index) => {
      if (attachment.type === "photo") {
        const photoIdx = photos.findIndex((photo) => photo.index === index);
        const gallery = photos.map((photo) => ({
          alt: photo.alt,
          height: photo.height,
          url: photo.url,
          width: photo.width,
        }));
        return (
          <a
            href={attachment.url}
            key={attachment.url}
            onClick={(event) => {
              if (!isPlainPrimaryClick(event)) return;
              event.preventDefault();
              openMediaLightbox(gallery, photoIdx >= 0 ? photoIdx : 0);
            }}
            rel="noreferrer noopener"
            target="_blank"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- 外部推文媒体直链 */}
            <img alt={formatCurationMediaAlt(title, index, media.length)} height={attachment.height ?? undefined} loading="lazy" src={attachment.url} width={attachment.width ?? undefined} />
          </a>
        );
      }
      return attachment.videoUrl ? (
        <XVideoPlayer isAnimatedGif={attachment.type === "animated_gif"} itemTitle={title} key={attachment.url} poster={attachment.previewUrl ?? attachment.url} tweetUrl={sourceUrl} videoUrl={attachment.videoUrl} />
      ) : (
        <XAppLink className="curation-detail__media-video" href={sourceUrl} key={attachment.url}>
          {/* eslint-disable-next-line @next/next/no-img-element -- 外部推文媒体直链 */}
          <img alt={formatCurationMediaAlt(title, index, media.length)} height={attachment.height ?? undefined} loading="lazy" src={attachment.previewUrl ?? attachment.url} width={attachment.width ?? undefined} />
          <span><Play aria-hidden="true" />视频内容 · 查看原始来源</span>
        </XAppLink>
      );
    })}
  </div>;
}

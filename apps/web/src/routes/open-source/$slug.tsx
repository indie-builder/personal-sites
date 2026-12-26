import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useEffect } from "react";

import { CopyMarkdownButton } from "@/components/copy-markdown-button";
import { OpenSourceDocumentTabs } from "@/components/open-source-document-tabs";
import { DetailLoadingChrome, DetailPage, DetailTopbar, LoadingDocument } from "@/components/page-shell";
import { SaveToShelfButton } from "@/components/reading-shelf-drawer";
import { markItemRead } from "@/components/reading-state";
import relatedStyles from "@/components/related-clippings.module.css";
import { AskAboutEntryButton, SelectionAskPopover } from "@/components/selection-ask-bar";
import styles from "@/components/open-source.module.css";
import { canonicalLinks, entryShareMeta } from "@/lib/metadata";
import { DEPLOY_FROZEN_BROWSER_SECONDS, DEPLOY_FROZEN_CDN_SECONDS, isValidContentId, NEGATIVE_CACHE_CONTROL, pageCacheControl, redirectUnexpectedSearch } from "@/lib/page-cache";
import { fetchOpenSourceEntry } from "@/functions/content";

export const Route = createFileRoute("/open-source/$slug")({
  server: {
    handlers: {
      GET: async ({ params, request, next }) => {
        const redirect = redirectUnexpectedSearch(request, { view: ["repository"] });
        if (redirect) return redirect;
        if (!isValidContentId(params.slug)) {
          const { setResponseHeader } = await import("@tanstack/react-start/server");
          setResponseHeader("Cache-Control", NEGATIVE_CACHE_CONTROL);
        }
        return next();
      },
    },
  },
  headers: () => ({ "Cache-Control": pageCacheControl(DEPLOY_FROZEN_CDN_SECONDS, DEPLOY_FROZEN_BROWSER_SECONDS) }),
  staleTime: Number.POSITIVE_INFINITY,
  preloadStaleTime: Number.POSITIVE_INFINITY,
  loader: async ({ params }) => {
    if (!isValidContentId(params.slug)) throw notFound();
    const entry = await fetchOpenSourceEntry({ data: { slug: params.slug } });
    if (!entry) throw notFound();
    return { entry };
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const { entry } = loaderData;
    const title = `${entry.repository}｜开源关注`;
    const description = entry.personalNote || entry.repository;
    const canonicalPath = `/open-source/${encodeURIComponent(entry.slug)}`;
    return {
      links: canonicalLinks(canonicalPath),
      meta: [
        { title },
        { name: "description", content: description },
        ...entryShareMeta({ canonicalPath, description, title }).meta,
      ],
    };
  },
  pendingComponent: OpenSourceEntryLoading,
  component: OpenSourceEntryPage,
});

function OpenSourceEntryLoading() {
  return (
    <DetailPage mainClassName="curation-home curation-detail curation-open-source-detail">
      <article aria-busy="true" aria-live="polite" className="curation-detail__article curation-open-source__article">
        <DetailLoadingChrome backLabel="返回开源关注" loadingLabel="正在打开仓库文档" />
        <section aria-label="正在读取中文阅读版" className={`curation-detail__section ${styles.documentSection}`}>
          <div className={styles.documentHeader}>
            <h2 className="curation-detail__eyebrow">仓库文档</h2>
          </div>
          <LoadingDocument />
        </section>
      </article>
    </DetailPage>
  );
}

function OpenSourceEntryPage() {
  const { entry } = Route.useLoaderData();
  const repositoryHost = new URL(entry.repositoryUrl).host;

  useEffect(() => {
    markItemRead(`os:${entry.slug}`);
  }, [entry.slug]);

  return (
    <DetailPage mainClassName="curation-home curation-detail curation-open-source-detail">
      <article className="curation-detail__article curation-open-source__article">
        <DetailTopbar
          actions={
            <>
              <CopyMarkdownButton id={entry.slug} type="open-source" />
              <AskAboutEntryButton contextLabel={entry.repository} contextSnippet={entry.personalNote || entry.parsedMarkdown?.slice(0, 480)} scope="open-source" />
              <SaveToShelfButton
                item={{
                  date: entry.evidence.checkedAt,
                  href: `/open-source/${entry.slug}`,
                  id: `os:${entry.slug}`,
                  section: "开源关注",
                  summary: entry.personalNote || undefined,
                  title: entry.repository,
                }}
              />
            </>
          }
          backHref="/open-source"
          backLabel="返回开源关注"
        />

        <header className={`curation-detail__header ${styles.detailHeader}`}>
          <h1>{entry.repository}</h1>
          <div className={styles.detailMeta}>
            <span>{repositoryHost}</span>
            {entry.evidence.checkedAt ? <span>检视于 {entry.evidence.checkedAt}</span> : null}
          </div>
        </header>

        {entry.personalNote ? (
          <section aria-label="判读" className={`curation-detail__section curation-detail__note ${styles.detailNote}`}>
            <h2 className="curation-detail__eyebrow">判读</h2>
            <p>{entry.personalNote}</p>
          </section>
        ) : null}

        <OpenSourceDocumentTabs
          parsedMarkdown={entry.parsedMarkdown ?? ""}
          readingSource={entry.readingSource ?? "model-translation"}
          readingSourcePath={entry.readingSourcePath ?? null}
          repository={entry.repository}
          repositoryUrl={entry.repositoryUrl}
          slug={entry.slug}
          sourceUrl={entry.evidence.url}
        />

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

        <footer aria-label="来源" className={`curation-detail__section curation-detail__source ${styles.detailFooter}`}>
          <a className={`curation-detail__cta ${styles.detailCta}`} href={entry.repositoryUrl} rel="noreferrer" target="_blank">
            在 GitHub 查看仓库
            <ArrowUpRight aria-hidden="true" />
          </a>
          <span className={`curation-detail__cta-host ${styles.detailHost}`}>{repositoryHost}</span>
        </footer>
      </article>
      <SelectionAskPopover containerSelector=".curation-detail__article" contextLabel={entry.repository} scope="open-source" />
    </DetailPage>
  );
}

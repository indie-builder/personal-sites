import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Suspense, type ReactNode } from "react";

import { AskJumpHighlight } from "@/components/ask-jump-highlight";
import { SectionMotionLifecycle } from "@/components/section-motion-lifecycle";
import { ContentSectionNavigation, type SiteSection } from "@/components/site-section-navigation";
import { ProfileReadingMode } from "@/components/profile-reading-mode";
import { SiteProfile } from "@/components/site-profile";
import { StreamSkeletonLines } from "@/components/stream-skeleton";
import styles from "@/components/open-source.module.css";
import uxStyles from "@/components/reading-ux.module.css";

/** 列表页流式骨架：与列表加载更多的骨架共用同一套样式。 */
export function FeedSkeleton({ label }: { label?: string }) {
  return (
    <div aria-atomic={label ? "true" : undefined} aria-busy="true" aria-live="polite" className="curation-home__stream-skeleton" role={label ? "status" : undefined}>
      {label ? <p className="curation-home__stream-loading">正在读取{label}…</p> : null}
      <StreamSkeletonLines />
    </div>
  );
}

/** 列表页共用壳：个人信息栏 + 版块导航 + 阅读流容器；数据由 children 自行流式补进。 */
export function FeedPage({ children, label, section }: { children: ReactNode; label: string; section: SiteSection }) {
  return (
    <main className="curation-home" id="site-main" tabIndex={-1}>
      <SiteProfile mobileSection={section} />
      <ProfileReadingMode />
      <SectionMotionLifecycle />
      <section aria-label={label} className="curation-home__feed site-section-motion">
        {/* 条目标题是 h3，需要一个节级 h2 维持标题层级（与每日动态的日期分组标题同模式）。 */}
        <h2 className="sr-only">{label}</h2>
        <ContentSectionNavigation current={section} />
        <Suspense fallback={<FeedSkeleton />}>{children}</Suspense>
      </section>
    </main>
  );
}

/** 详情页共用壳：完整 main 与个人信息栏；mainClassName 承载各板块的修饰类。 */
export function DetailPage({ children, mainClassName = "curation-home curation-detail" }: { children: ReactNode; mainClassName?: string }) {
  return (
    <main className={mainClassName} id="site-main" tabIndex={-1}>
      <SiteProfile />
      <ProfileReadingMode />
      <AskJumpHighlight />
      {children}
    </main>
  );
}

/** 详情页返回链接的合法目标：各板块列表页与首页。 */
export type SiteBackHref = "/" | "/ai-news" | "/curation" | "/prompts" | "/design" | "/douyin" | "/open-source";

/** 详情页顶部的返回导航（真实返回链接）与可选操作槽。 */
export function DetailTopbar({ actions, backClassName, backHref, backLabel, className = "curation-detail__back" }: {
  actions?: ReactNode;
  backClassName?: string;
  backHref: SiteBackHref;
  backLabel: string;
  className?: string;
}) {
  return (
    <nav aria-label="返回" className={actions ? `${className} ${uxStyles.topbarRow}` : className}>
      <Link className={backClassName} to={backHref}>
        <ArrowLeft aria-hidden="true" />
        {backLabel}
      </Link>
      {actions ? <div className={uxStyles.topbarActions}>{actions}</div> : null}
    </nav>
  );
}

/** 详情页加载占位的三行文档骨架（样式见 open-source.module.css）。 */
export function LoadingDocument() {
  return (
    <div aria-hidden="true" className={styles.loadingDocument}>
      <span className={styles.loadingLine} />
      <span className={`${styles.loadingLine} ${styles.loadingLineMedium}`} />
      <span className={`${styles.loadingLine} ${styles.loadingLineShort}`} />
    </div>
  );
}

/** 剪报簿族详情页的加载占位骨架：返回链接占位 + 正在打开提示 + 标题占位。 */
export function DetailLoadingChrome({ backLabel, loadingLabel }: { backLabel: string; loadingLabel: string }) {
  return (
    <>
      <nav aria-label="返回" className="curation-detail__back">
        <span className={styles.loadingBack}>
          <ArrowLeft aria-hidden="true" />
          {backLabel}
        </span>
      </nav>
      <header className="curation-detail__header">
        <p className={styles.loadingLabel}>{loadingLabel}</p>
        <span aria-hidden="true" className={styles.loadingTitle} />
      </header>
    </>
  );
}

import { openArchiveAtlas } from "@/components/archive-atlas-drawer";
import { openReadingShelf } from "@/components/reading-shelf-drawer";
import { useSavedItems } from "@/components/reading-state";
import { SectionNavigationLink } from "@/components/section-navigation-link";
import { openSiteSearch } from "@/components/site-search-palette";

import styles from "./site-section-navigation.module.css";

export type SiteSection = "home" | "ai-news" | "daily" | "prompts" | "design" | "douyin" | "open-source";

/** 版块导航的合法目标路径，TanStack 路由按字面量类型校验。 */
export type SiteSectionHref = "/" | "/ai-news" | "/curation" | "/prompts" | "/design" | "/douyin" | "/open-source";

// 刊头只包含阅读版块；问答由个人简介中的角色打开。
const siblingSections: Array<{ href: SiteSectionHref; id: Exclude<SiteSection, "home">; label: string }> = [
  { href: "/ai-news", id: "ai-news", label: "每日动态" },
  { href: "/curation", id: "daily", label: "每日关注" },
  { href: "/prompts", id: "prompts", label: "提示词" },
  { href: "/design", id: "design", label: "设计收藏" },
  { href: "/douyin", id: "douyin", label: "抖音收藏" },
  { href: "/open-source", id: "open-source", label: "开源关注" },
];

const homeSection = { href: "/" as const, id: "home" as const, label: "首页" };

export function MobileSectionNavigation({ current }: { current: SiteSection }) {
  const savedItems = useSavedItems();
  return (
    <div className={styles.mobileNavigation} data-mobile-navigation>
      <nav aria-label="内容导航" className={styles.navigation}>
        {[homeSection, ...siblingSections].map((section) => (
          <SectionNavigationLink
            aria-current={current === section.id ? "page" : undefined}
            className={styles.link}
            from={current}
            href={section.href}
            key={`${current}-${section.id}`}
            to={section.id}
          >
            {section.label}
          </SectionNavigationLink>
        ))}
        <button className={`${styles.link} ${styles.utilityButton}`} onClick={() => openSiteSearch()} type="button">
          检索
        </button>
        <button className={`${styles.link} ${styles.utilityButton}`} onClick={() => openArchiveAtlas()} type="button">
          年鉴
        </button>
        <button className={`${styles.link} ${styles.utilityButton}`} onClick={() => openReadingShelf()} type="button">
          暂存{savedItems.length > 0 ? <>{" "}<span className={styles.count}>{savedItems.length}</span></> : null}
        </button>
      </nav>
    </div>
  );
}

// 桌面刊头：当前版块是 Title 档刊名，兄弟版块收为 quiet 同行链接，
// 整个头部共享一条细线——导航不再使用 tab 语法。桌面无独立「首页」：/ 的右侧即每日动态，
// 「首页」只保留在移动端导航（回到展开的个人资料）。
export function ContentSectionNavigation({ current }: { current: SiteSection }) {
  const savedItems = useSavedItems();
  const currentSection = siblingSections.find((section) => section.id === current) ?? siblingSections[0];
  const siblings = siblingSections.filter((section) => section.id !== currentSection.id);
  return (
    <nav aria-label="内容导航" className={styles.contentNavigation}>
      <span aria-current="page" className={styles.current}>
        {currentSection.label}
      </span>
      <div className={styles.siblings}>
        {siblings.map((section) => (
          <SectionNavigationLink
            className={styles.siblingLink}
            from={current}
            href={section.href}
            key={`${current}-${section.id}`}
            to={section.id}
          >
            {section.label}
          </SectionNavigationLink>
        ))}
        <span aria-hidden="true" className={styles.utilityDivider} />
        <button
          className={`${styles.siblingLink} ${styles.utilityButton}`}
          onClick={() => openSiteSearch()}
          title="全站检索（⌘K / /）"
          type="button"
        >
          索引{" "}<kbd className={styles.kbd}>⌘K</kbd>
        </button>
        <button
          className={`${styles.siblingLink} ${styles.utilityButton}`}
          onClick={() => openArchiveAtlas()}
          title="档案年鉴密度标尺"
          type="button"
        >
          年鉴
        </button>
        <button
          className={`${styles.siblingLink} ${styles.utilityButton}`}
          onClick={() => openReadingShelf()}
          title="本地暂存夹（s）"
          type="button"
        >
          暂存{savedItems.length > 0 ? <>{" "}<span className={styles.count}>{savedItems.length}</span></> : null}
        </button>
      </div>
    </nav>
  );
}

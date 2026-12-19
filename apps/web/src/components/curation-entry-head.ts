import type { CurationItem } from "@/lib/curation-types";
import { canonicalLinks, entryShareMeta } from "@/lib/metadata";
import type { fetchCurationEntry } from "@/functions/content";

export type CurationEntryContext = "curation" | "design" | "prompts";

type RawCurationEntryData = NonNullable<Awaited<ReturnType<typeof fetchCurationEntry>>>;
export type CurationEntryData = Omit<RawCurationEntryData, "related"> & {
  related?: RawCurationEntryData["related"];
};

/** 板块归属：详情返回链接、页面标题共用同一份解析。 */
const SECTION_BY_CONTEXT: Record<
  CurationEntryContext,
  (item: CurationItem) => {
    backHref: "/curation" | "/design" | "/douyin" | "/prompts";
    backLabel: string;
    label: string;
  }
> = {
  curation: (item) =>
    item.source.platform === "douyin"
      ? { backHref: "/douyin", backLabel: "返回抖音收藏", label: "抖音收藏" }
      : { backHref: "/curation", backLabel: "返回每日关注", label: "每日关注" },
  design: () => ({ backHref: "/design", backLabel: "返回设计收藏", label: "设计收藏" }),
  prompts: () => ({ backHref: "/prompts", backLabel: "返回提示词", label: "提示词" }),
};

export function getCurationEntrySection(context: CurationEntryContext, item: CurationItem) {
  return SECTION_BY_CONTEXT[context](item);
}

/** 各栏目详情共享条目，canonical 统一指向每日关注的收录 URL。 */
export function buildCurationEntryHead({ context, entry }: { context: CurationEntryContext; entry: CurationEntryData }) {
  const section = getCurationEntrySection(context, entry.item);
  const title = `${entry.item.title}｜${section.label}`;
  const canonicalPath = `/curation/${encodeURIComponent(entry.item.id)}`;
  return {
    links: canonicalLinks(canonicalPath),
    meta: [
      { title },
      { name: "description", content: entry.item.summary },
      ...entryShareMeta({ canonicalPath, description: entry.item.summary, title }).meta,
    ],
  };
}

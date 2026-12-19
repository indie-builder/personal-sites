export const SITE_SEARCH_SCOPES = [
  "all",
  "ai-news",
  "daily",
  "prompts",
  "design",
  "douyin",
  "open-source",
] as const;

export type SiteSearchScope = (typeof SITE_SEARCH_SCOPES)[number];
export type SiteSearchResultScope = Exclude<SiteSearchScope, "all">;

export const SITE_SEARCH_SCOPE_LABELS: Record<SiteSearchScope, string> = {
  all: "全部",
  "ai-news": "每日动态",
  daily: "每日关注",
  prompts: "提示词",
  design: "设计收藏",
  douyin: "抖音收藏",
  "open-source": "开源关注",
};

export const SITE_SEARCH_DEFAULT_LIMIT = 18;
export const SITE_SEARCH_MAX_LIMIT = 30;
export const SITE_SEARCH_MAX_QUERY_LENGTH = 100;

export type SiteSearchHit = {
  id: string;
  scope: SiteSearchResultScope;
  title: string;
  snippet: string;
  href: string;
  publishedAt: string | null;
  tags: string[];
  meta: string;
};

export type SiteSearchResponse = {
  query: string;
  scope: SiteSearchScope;
  total: number;
  items: SiteSearchHit[];
};

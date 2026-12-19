import { io } from "@site/effect";
import { Effect, Schema } from "effect";

import type { SiteSectionHref } from "@/components/site-section-navigation";
import {
  SITE_SEARCH_DEFAULT_LIMIT,
  SITE_SEARCH_SCOPES,
  type SiteSearchHit,
  type SiteSearchResponse,
  type SiteSearchResultScope,
  type SiteSearchScope,
} from "@/lib/site-search-types";

export const OPEN_SEARCH_EVENT = "personal-site:open-search";
export const OPEN_ATLAS_EVENT = "personal-site:open-atlas";
export const SEARCH_DEBOUNCE_MS = 160;
export const SEARCH_HISTORY_LIMIT = 5;

const HISTORY_STORAGE_KEY = "personal-site:search-history";

const RESULT_SCOPES = [
  "ai-news",
  "daily",
  "prompts",
  "design",
  "douyin",
  "open-source",
] as const satisfies readonly SiteSearchResultScope[];

export const QUICK_SECTIONS: ReadonlyArray<{ href: SiteSectionHref; label: string; meta: string }> = [
  { href: "/ai-news", label: "每日动态", meta: "AI 新闻" },
  { href: "/curation", label: "每日关注", meta: "剪报" },
  { href: "/prompts", label: "提示词", meta: "可复制" },
  { href: "/design", label: "设计收藏", meta: "灵感" },
  { href: "/douyin", label: "抖音收藏", meta: "视频笔记" },
  { href: "/open-source", label: "开源关注", meta: "仓库" },
];

export type SiteSearchStatus = "idle" | "loading" | "ready" | "error";

const searchHitSchema = Schema.Struct({
  id: Schema.String,
  scope: Schema.Literals(RESULT_SCOPES),
  title: Schema.String,
  snippet: Schema.String,
  href: Schema.String,
  publishedAt: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String).pipe(Schema.mutable),
  meta: Schema.String,
});

export const searchResponseSchema = Schema.Struct({
  query: Schema.String,
  scope: Schema.Literals(SITE_SEARCH_SCOPES),
  total: Schema.Number,
  items: Schema.Array(searchHitSchema).pipe(Schema.mutable),
});

const historySchema = Schema.Array(Schema.String).pipe(Schema.mutable);

export function readOpenQuery(event: Event): string | undefined {
  if (!(event instanceof CustomEvent)) return undefined;
  const detail: unknown = event.detail;
  if (typeof detail !== "object" || detail === null || !("query" in detail)) return undefined;
  return typeof detail.query === "string" ? detail.query : undefined;
}

export function readSearchHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = Schema.decodeUnknownSync(historySchema)(JSON.parse(raw));
    return parsed
      .map((item) => item.trim())
      .filter((item) => item.length >= 2)
      .slice(0, SEARCH_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

export function writeSearchHistory(items: string[]): void {
  try {
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, SEARCH_HISTORY_LIMIT)));
  } catch {
    // 隐私模式或存储受限时跳过历史持久化。
  }
}

export function clearSearchHistoryStorage(): void {
  try {
    window.localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // 隐私模式忽略清理失败。
  }
}

export function appendSearchHistory(current: string[], value: string): string[] {
  const normalized = value.trim();
  if (normalized.length < 2) return current;
  const next = [normalized, ...current.filter((item) => item !== normalized)].slice(0, SEARCH_HISTORY_LIMIT);
  writeSearchHistory(next);
  return next;
}

export function fetchSiteSearch(query: string, scope: SiteSearchScope, externalSignal: AbortSignal) {
  const params = new URLSearchParams({
    q: query,
    scope,
    limit: String(SITE_SEARCH_DEFAULT_LIMIT),
  });
  return Effect.gen(function* () {
    const result = yield* io("site-search.fetch", (signal) =>
      fetch(`/api/search?${params.toString()}`, {
        signal: AbortSignal.any([signal, externalSignal]),
      }),
    );
    if (!result.ok) {
      return yield* Effect.fail(new Error(`搜索请求失败（${result.status}）`));
    }
    const raw: unknown = yield* io("site-search.json", () => result.json());
    return yield* Schema.decodeUnknownEffect(searchResponseSchema)(raw);
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildHighlightPattern(query: string): RegExp | null {
  const tokens = Array.from(
    new Set(
      query
        .trim()
        .split(/\s+/)
        .map((token) => token.trim())
        .filter((token) => token.length > 0),
    ),
  ).sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return null;
  return new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
}

export function splitHighlightParts(text: string, pattern: RegExp | null): string[] | null {
  if (!pattern || !text) return null;
  const parts = text.split(pattern);
  return parts.length <= 1 ? null : parts;
}

export function isImeComposing(event: { nativeEvent: { isComposing: boolean; keyCode: number } }): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

export function formatHitDate(value: string | null): string | null {
  if (!value) return null;
  return value.slice(0, 10);
}

export function buildHitMetaParts(hit: SiteSearchHit): string[] {
  return [formatHitDate(hit.publishedAt), hit.meta, hit.tags.slice(0, 2).join(" / ")].filter(
    (part): part is string => Boolean(part),
  );
}

export function formatSearchStatusLabel(input: {
  trimmedQuery: string;
  status: SiteSearchStatus;
  errorMessage: string | null;
  response: SiteSearchResponse | null;
}): string {
  const { trimmedQuery, status, errorMessage, response } = input;
  if (trimmedQuery.length === 0) return "";
  if (status === "loading") return "正在搜索…";
  if (status === "error") return errorMessage ?? "搜索暂时不可用，请稍后重试。";
  if (!response || response.items.length === 0) return `未找到「${trimmedQuery}」的相关内容`;
  if (response.total > response.items.length) {
    return `找到 ${response.total} 条结果，显示前 ${response.items.length} 条`;
  }
  return `找到 ${response.total} 条结果`;
}

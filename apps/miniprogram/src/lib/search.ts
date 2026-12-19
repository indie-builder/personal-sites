import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { OperationError } from "@site/effect";
import { requestWithCancel, SITE_ORIGIN } from "./platform";

export const SEARCH_SCOPES = [
  { id: "all", label: "全部" },
  { id: "ai-news", label: "每日动态" },
  { id: "daily", label: "每日关注" },
  { id: "prompts", label: "提示词" },
  { id: "design", label: "设计收藏" },
  { id: "douyin", label: "抖音收藏" },
  { id: "open-source", label: "开源关注" },
] as const;

export type SearchScope = (typeof SEARCH_SCOPES)[number]["id"];
export type SearchResultScope = Exclude<SearchScope, "all">;

export const SEARCH_LIMIT = 18;
export const SEARCH_MAX_QUERY_LENGTH = 100;

const ScopeSchema = Schema.Literals(["all", "ai-news", "daily", "prompts", "design", "douyin", "open-source"]);
const ResultScopeSchema = Schema.Literals(["ai-news", "daily", "prompts", "design", "douyin", "open-source"]);

const SearchHitSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  scope: ResultScopeSchema,
  title: Schema.String,
  snippet: Schema.String,
  href: Schema.String,
  publishedAt: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  meta: Schema.String,
});

const SearchResponseSchema = Schema.Struct({
  query: Schema.String,
  scope: ScopeSchema,
  total: Schema.Number,
  items: Schema.Array(SearchHitSchema),
});

export type SiteSearchHit = typeof SearchHitSchema.Type;
export type SiteSearchResponse = typeof SearchResponseSchema.Type;

export const searchSite = Effect.fn("Search.query")(function* (
  query: string,
  scope: SearchScope = "all",
  registerCancel?: (cancel: () => void) => void,
): Effect.fn.Return<SiteSearchResponse, OperationError | Schema.SchemaError> {
  const trimmed = query.trim();
  if (!trimmed) return { query: "", scope, total: 0, items: [] };
  if (trimmed.length > SEARCH_MAX_QUERY_LENGTH) {
    return yield* Effect.fail(new OperationError("search.query", new Error(`搜索词请控制在 ${SEARCH_MAX_QUERY_LENGTH} 字以内。`)));
  }
  const path = `/api/search?q=${encodeURIComponent(trimmed)}&scope=${encodeURIComponent(scope)}&limit=${SEARCH_LIMIT}`;
  return yield* requestWithCancel(path, SearchResponseSchema, SITE_ORIGIN, registerCancel);
});

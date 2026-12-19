import { attempt, type OperationError } from "@site/effect";
import { searchArchivedItems } from "@site/public-data/ai-news/archive.mjs";
import "@tanstack/react-start/server-only";

import { statSync } from "node:fs";
import { Effect, Schema, Struct } from "effect";

import { getAiNewsArchive } from "@/lib/ai-news-archive.server";
import { searchAiNewsDocuments } from "@/lib/ai-news";
import { getAiNewsCategoryLabel } from "@/lib/ai-news-types";
import { resolveLocalDataFile } from "@/lib/bundled-file";
import { PROMPT_TAG } from "@/lib/curation";
import { curationItemSchema } from "@/lib/curation-schema";
import { getOpenSourceListEntries } from "@/lib/open-source";
import { getOpenSourceCategoryLabel, getOpenSourceDimensionLabel } from "@/lib/open-source-types";
import { contentJsonRowSchema, getPublicDatabase } from "@/lib/public-database";
import {
  SITE_SEARCH_DEFAULT_LIMIT,
  SITE_SEARCH_MAX_LIMIT,
  type SiteSearchHit,
  type SiteSearchResponse,
  type SiteSearchResultScope,
  type SiteSearchScope,
} from "@/lib/site-search-types";

const STAT_CHECK_INTERVAL_MS = 1_000;
const SNIPPET_LENGTH = 120;
const MAX_TOKENS = 8;
const SCORE_SATURATION_K = 8;

const curationSearchRowSchema = curationItemSchema.mapFields(
  Struct.pick([
    "author",
    "collectedAt",
    "design",
    "id",
    "publishedAt",
    "source",
    "summary",
    "tags",
    "text",
    "title",
  ]),
);

const decodeContentJsonRow = Schema.decodeUnknownSync(contentJsonRowSchema);
const decodeCurationSearchRow = Schema.decodeUnknownSync(curationSearchRowSchema);

const zhWordSegmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });

type CurationIndexEntry = {
  id: string;
  platform: "douyin" | "x";
  isDesign: boolean;
  isPrompt: boolean;
  title: string;
  summary: string;
  text: string;
  tags: string[];
  authorName: string;
  authorHandle: string;
  publishedAt: string | null;
  collectedAt: string | null;
  titleLc: string;
  tagsLc: string;
  summaryLc: string;
  textLc: string;
  authorLc: string;
};

type CurationIndexCache = {
  entries: CurationIndexEntry[];
  lastCheckedAt: number;
  mtimeMs: number;
};

type RankedHit = {
  hit: SiteSearchHit;
  normalizedScore: number;
  sortDate: string;
};

type ParsedQuery = {
  phrase: string;
  tokens: string[];
};

const curationIndexCaches = new WeakMap<object, CurationIndexCache>();

function occurrences(text: string, needle: string) {
  let count = 0;
  let start = 0;
  while (true) {
    const index = text.indexOf(needle, start);
    if (index < 0) return count;
    count += 1;
    start = index + needle.length;
  }
}

function normalizeScore(rawScore: number) {
  return rawScore / (rawScore + SCORE_SATURATION_K);
}

function clampLimit(limit: number | undefined) {
  if (limit === undefined || !Number.isFinite(limit)) return SITE_SEARCH_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), SITE_SEARCH_MAX_LIMIT);
}

function parseQuery(raw: string): ParsedQuery | null {
  const phrase = raw.trim().toLocaleLowerCase("en-US");
  if (!phrase) return null;

  const unique = new Set<string>();
  for (const part of phrase.split(/\s+/u)) {
    if (!part) continue;
    if (/[\u3400-\u9FFF]/u.test(part) && part.length > 1) {
      let addedSegment = false;
      for (const seg of zhWordSegmenter.segment(part)) {
        const value = seg.segment.trim();
        if (value.length >= 2 && (/^[a-z0-9._-]+$/u.test(value) || /^[\u3400-\u9FFF]{2,}$/u.test(value))) {
          unique.add(value);
          addedSegment = true;
          if (unique.size >= MAX_TOKENS) break;
        }
      }
      if (!addedSegment) unique.add(part);
    } else {
      unique.add(part);
    }
    if (unique.size >= MAX_TOKENS) break;
  }

  return { phrase, tokens: [...unique] };
}

function scoreFields(
  fields: { authorLc: string; summaryLc: string; tagsLc: string; textLc: string; titleLc: string },
  parsed: ParsedQuery,
) {
  const scoreNeedle = (needle: string) =>
    occurrences(fields.titleLc, needle) * 8
    + occurrences(fields.tagsLc, needle) * 5
    + occurrences(fields.summaryLc, needle) * 3
    + occurrences(fields.textLc, needle)
    + occurrences(fields.authorLc, needle) * 2;

  const phraseScore = scoreNeedle(parsed.phrase);
  if (parsed.tokens.length <= 1) return phraseScore;

  let tokenScore = 0;
  let matchedTokens = 0;
  for (const token of parsed.tokens) {
    const score = scoreNeedle(token);
    if (score > 0) {
      tokenScore += score;
      matchedTokens += 1;
    }
  }
  if (matchedTokens === 0) return phraseScore;
  return phraseScore + tokenScore * (matchedTokens / parsed.tokens.length) * 0.5;
}

function extractSnippet(text: string, needles: readonly string[]) {
  const compact = text.replace(/\s+/gu, " ").trim();
  if (!compact) return "";
  if (compact.length <= SNIPPET_LENGTH) return compact;

  const lower = compact.toLocaleLowerCase("en-US");
  let matchIndex = -1;
  for (const needle of needles) {
    if (!needle) continue;
    const index = lower.indexOf(needle);
    if (index !== -1) {
      matchIndex = index;
      break;
    }
  }
  if (matchIndex === -1) {
    return `${compact.slice(0, SNIPPET_LENGTH).trimEnd()}…`;
  }

  const half = Math.floor(SNIPPET_LENGTH / 2);
  let start = Math.max(0, matchIndex - half);
  let end = start + SNIPPET_LENGTH;
  if (end > compact.length) {
    end = compact.length;
    start = Math.max(0, end - SNIPPET_LENGTH);
  }
  const prefix = start > 0 ? "…" : "";
  const suffix = end < compact.length ? "…" : "";
  return `${prefix}${compact.slice(start, end).trim()}${suffix}`;
}

function pickSnippet(primary: string, secondary: string, parsed: ParsedQuery) {
  const needles = [parsed.phrase, ...parsed.tokens];
  const primaryLc = primary.toLocaleLowerCase("en-US");
  const secondaryLc = secondary.toLocaleLowerCase("en-US");
  if (primary && primaryLc.includes(parsed.phrase)) {
    return extractSnippet(primary, [parsed.phrase]);
  }
  if (secondary && secondaryLc.includes(parsed.phrase)) {
    return extractSnippet(secondary, [parsed.phrase]);
  }
  if (primary && parsed.tokens.some((token) => primaryLc.includes(token))) {
    return extractSnippet(primary, needles);
  }
  if (secondary && parsed.tokens.some((token) => secondaryLc.includes(token))) {
    return extractSnippet(secondary, needles);
  }
  return extractSnippet(primary || secondary, needles);
}

function getCurationIndex(): CurationIndexCache {
  const database = getPublicDatabase();
  const cached = curationIndexCaches.get(database);
  const now = Date.now();
  if (cached && now - cached.lastCheckedAt < STAT_CHECK_INTERVAL_MS) {
    return cached;
  }

  const localFile = resolveLocalDataFile("curation.sqlite");
  const mtimeMs = localFile ? statSync(localFile).mtimeMs : 0;
  if (cached && cached.mtimeMs === mtimeMs) {
    cached.lastCheckedAt = now;
    return cached;
  }

  const rows = database.prepare("SELECT content_json FROM curation_items").all();
  const entries: CurationIndexEntry[] = rows.map((rawRow) => {
    const item = decodeCurationSearchRow(JSON.parse(decodeContentJsonRow(rawRow).content_json));
    const platform = item.source.platform;
    const isDesign = platform === "x" && item.design?.status === "include";
    const isPrompt = platform === "x" && item.tags.includes(PROMPT_TAG);
    return {
      authorHandle: item.author.handle,
      authorLc: `${item.author.name} ${item.author.handle}`.toLocaleLowerCase("en-US"),
      authorName: item.author.name,
      collectedAt: item.collectedAt,
      id: item.id,
      isDesign,
      isPrompt,
      platform,
      publishedAt: item.publishedAt,
      summary: item.summary,
      summaryLc: item.summary.toLocaleLowerCase("en-US"),
      tags: item.tags,
      tagsLc: item.tags.join(" ").toLocaleLowerCase("en-US"),
      text: item.text,
      textLc: item.text.toLocaleLowerCase("en-US"),
      title: item.title,
      titleLc: item.title.toLocaleLowerCase("en-US"),
    };
  });

  const nextCache: CurationIndexCache = { entries, lastCheckedAt: now, mtimeMs };
  curationIndexCaches.set(database, nextCache);
  return nextCache;
}

function resolveCurationScope(entry: CurationIndexEntry, requested: SiteSearchScope): SiteSearchResultScope | null {
  if (requested === "all") {
    if (entry.platform === "douyin") return "douyin";
    if (entry.isPrompt) return "prompts";
    if (entry.isDesign) return "design";
    return "daily";
  }
  if (requested === "douyin") return entry.platform === "douyin" ? "douyin" : null;
  if (requested === "daily") return entry.platform === "x" ? "daily" : null;
  if (requested === "design") return entry.isDesign ? "design" : null;
  if (requested === "prompts") return entry.isPrompt ? "prompts" : null;
  return null;
}

function curationHref(scope: SiteSearchResultScope, id: string) {
  const encodedId = encodeURIComponent(id);
  if (scope === "prompts") return `/prompts/${encodedId}`;
  if (scope === "design") return `/design/${encodedId}`;
  return `/curation/${encodedId}`;
}

function searchCurationHits(parsed: ParsedQuery, scope: SiteSearchScope): RankedHit[] {
  const { entries } = getCurationIndex();
  const hits: RankedHit[] = [];

  for (const entry of entries) {
    const resolvedScope = resolveCurationScope(entry, scope);
    if (!resolvedScope) continue;
    const rawScore = scoreFields(entry, parsed);
    if (rawScore <= 0) continue;
    hits.push({
      hit: {
        href: curationHref(resolvedScope, entry.id),
        id: entry.id,
        meta: entry.platform === "douyin" ? `抖音 · ${entry.authorName}` : `X · @${entry.authorHandle}`,
        publishedAt: entry.publishedAt,
        scope: resolvedScope,
        snippet: pickSnippet(entry.summary, entry.text, parsed),
        tags: entry.tags,
        title: entry.title,
      },
      normalizedScore: normalizeScore(rawScore),
      sortDate: entry.publishedAt ?? "",
    });
  }

  return hits;
}

function searchOpenSourceHits(parsed: ParsedQuery) {
  return getOpenSourceListEntries().pipe(
    Effect.map((entries) => {
      const hits: RankedHit[] = [];
      for (const entry of entries) {
        const categoryLabel = getOpenSourceCategoryLabel(entry.category);
        const dimensionLabels = entry.dimensions.map(getOpenSourceDimensionLabel);
        const tags = [categoryLabel, ...dimensionLabels];
        const rawScore = scoreFields(
          {
            authorLc: "",
            summaryLc: entry.sourceSummary.toLocaleLowerCase("en-US"),
            tagsLc: [...tags, entry.category, ...entry.dimensions].join(" ").toLocaleLowerCase("en-US"),
            textLc: `${entry.slug} ${entry.status} ${entry.type}`.toLocaleLowerCase("en-US"),
            titleLc: entry.repository.toLocaleLowerCase("en-US"),
          },
          parsed,
        );
        if (rawScore <= 0) continue;
        hits.push({
          hit: {
            href: `/open-source/${encodeURIComponent(entry.slug)}`,
            id: entry.slug,
            meta: `${categoryLabel} · ${entry.status}`,
            publishedAt: entry.checkedAt,
            scope: "open-source",
            snippet: extractSnippet(entry.sourceSummary, [parsed.phrase, ...parsed.tokens]),
            tags,
            title: entry.repository,
          },
          normalizedScore: normalizeScore(rawScore),
          sortDate: entry.checkedAt,
        });
      }
      return hits;
    }),
  );
}

function hasSupabasePublicEnv() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY);
}

function searchAiNewsHits(parsed: ParsedQuery, limit: number) {
  return Effect.gen(function* () {
    const localItems = yield* attempt("site-search.ai-news", () =>
      searchArchivedItems(getAiNewsArchive(), parsed.phrase, limit),
    );
    const merged = new Map<string, RankedHit>();

    for (const item of localItems) {
      if (item.score <= 0) continue;
      const categoryLabel = getAiNewsCategoryLabel(item.category);
      merged.set(item.id, {
        hit: {
          href: `/ai-news/${encodeURIComponent(item.id)}`,
          id: item.id,
          meta: [categoryLabel, item.sourceName].filter(Boolean).join(" · "),
          publishedAt: item.publishedAt,
          scope: "ai-news",
          snippet: pickSnippet(item.summary, item.reason, parsed),
          tags: categoryLabel ? [categoryLabel] : [],
          title: item.title,
        },
        normalizedScore: normalizeScore(item.score),
        sortDate: item.publishedAt ?? "",
      });
    }

    if (hasSupabasePublicEnv()) {
      const liveDocs = yield* searchAiNewsDocuments(parsed.phrase, limit).pipe(
        Effect.catch(() => Effect.succeed([])),
      );
      for (const doc of liveDocs) {
        if (doc.score <= 0) continue;
        const existing = merged.get(doc.sourceId);
        merged.set(doc.sourceId, {
          hit: {
            href: `/ai-news/${encodeURIComponent(doc.sourceId)}`,
            id: doc.sourceId,
            meta: existing?.hit.meta || "每日动态",
            publishedAt: doc.publishedAt,
            scope: "ai-news",
            snippet: extractSnippet(doc.content, [parsed.phrase, ...parsed.tokens]),
            tags: existing?.hit.tags ?? [],
            title: doc.title,
          },
          normalizedScore: normalizeScore(doc.score),
          sortDate: doc.publishedAt ?? "",
        });
      }
    }

    return [...merged.values()];
  });
}

export function searchSiteArchive(input: {
  query: string;
  scope?: SiteSearchScope;
  limit?: number;
}): Effect.Effect<SiteSearchResponse, OperationError> {
  const scope = input.scope ?? "all";
  const limit = clampLimit(input.limit);
  const parsed = parseQuery(input.query);
  if (!parsed) {
    return Effect.succeed({ items: [], query: "", scope, total: 0 });
  }

  return Effect.gen(function* () {
    const includeCuration = scope !== "ai-news" && scope !== "open-source";
    const includeOpenSource = scope === "all" || scope === "open-source";
    const includeAiNews = scope === "all" || scope === "ai-news";

    const [curationHits, openSourceHits, aiNewsHits] = yield* Effect.all(
      [
        includeCuration
          ? attempt("site-search.curation", () => searchCurationHits(parsed, scope))
          : Effect.succeed<RankedHit[]>([]),
        includeOpenSource ? searchOpenSourceHits(parsed) : Effect.succeed<RankedHit[]>([]),
        includeAiNews ? searchAiNewsHits(parsed, limit) : Effect.succeed<RankedHit[]>([]),
      ],
      { concurrency: 3 },
    );

    const allHits = [...curationHits, ...openSourceHits, ...aiNewsHits].sort(
      (left, right) =>
        right.normalizedScore - left.normalizedScore
        || right.sortDate.localeCompare(left.sortDate)
        || right.hit.id.localeCompare(left.hit.id),
    );

    return {
      items: allHits.slice(0, limit).map((entry) => entry.hit),
      query: input.query.trim(),
      scope,
      total: allHits.length,
    };
  });
}

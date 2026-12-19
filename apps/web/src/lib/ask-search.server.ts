import { attempt } from "@site/effect";
import { Effect } from "effect";

import "@tanstack/react-start/server-only";

import { searchAiNewsDocuments } from "@/lib/ai-news";
import { getAskSearchFallbackTerms } from "@/lib/ask-search-terms";
import { searchLocalAskDocuments } from "@/lib/curation-search.server";
import type { AskScope, AskSource } from "@/lib/ask-types";

type SearchDocument = AskSource & { score: number };

type RankedBatch = { documents: SearchDocument[]; weight?: number };

const DEFAULT_ASK_SEARCH_LIMIT = 6;

function fuseAskSearchDocuments(batches: RankedBatch[], limit = DEFAULT_ASK_SEARCH_LIMIT): SearchDocument[] {
  const fused = new Map<string, { document: SearchDocument; matches: number; rawScore: number; score: number }>();
  for (const { documents, weight = 1 } of batches) {
    documents.forEach((document, index) => {
      const existing = fused.get(document.id) ?? { document, matches: 0, rawScore: 0, score: 0 };
      existing.matches += 1;
      existing.rawScore += document.score;
      existing.score += weight / (index + 1);
      fused.set(document.id, existing);
    });
  }
  return [...fused.values()]
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.matches - left.matches ||
        right.rawScore - left.rawScore ||
        (right.document.publishedAt ?? "").localeCompare(left.document.publishedAt ?? ""),
    )
    .slice(0, limit)
    .map(({ document, score }) => ({ ...document, score }));
}

function searchDocuments(query: string, scope: AskScope, limit = DEFAULT_ASK_SEARCH_LIMIT) {
  return Effect.gen(function* () {
    const localScopes =
      scope === "all" ? (["profile", "daily", "open-source"] as const) : scope === "ai-news" ? [] : [scope];
    const searchLocal = attempt("ask.local-search", () =>
      localScopes.map((localScope) => ({
        documents:
          limit === DEFAULT_ASK_SEARCH_LIMIT
            ? searchLocalAskDocuments(query, localScope)
            : searchLocalAskDocuments(query, localScope, limit),
      })),
    );
    const includeAiNews = scope === "all" || scope === "ai-news";
    const [aiDocuments, localBatches] = includeAiNews
      ? yield* Effect.all(
          [
            searchAiNewsDocuments(query, limit).pipe(
              Effect.map((documents) =>
                documents.map((document) => ({
                  ...document,
                  scope: "ai-news" as const,
                  section: null,
                })),
              ),
            ),
            localScopes.length > 0 ? searchLocal : Effect.succeed([] as RankedBatch[]),
          ],
          { concurrency: 2 },
        )
      : [[], yield* searchLocal];
    const batches: RankedBatch[] = aiDocuments.length > 0 ? [...localBatches, { documents: aiDocuments }] : localBatches;
    return fuseAskSearchDocuments(batches, limit);
  });
}

function toAskSource(document: SearchDocument): AskSource {
  const { score: _, ...source } = document;
  return source;
}

export function searchAskDocuments(query: string, scope: AskScope, limit = DEFAULT_ASK_SEARCH_LIMIT) {
  return Effect.gen(function* () {
    const exactDocuments = yield* searchDocuments(query, scope, limit);
    if (exactDocuments.length >= limit) return exactDocuments.slice(0, limit).map(toAskSource);

    const fallbackTerms = getAskSearchFallbackTerms(query);
    if (fallbackTerms.length === 0) return exactDocuments.map(toAskSource);

    const seenCounts = new Map<string, number>();
    for (const document of exactDocuments) seenCounts.set(document.id, 1);
    const hasExactMatches = exactDocuments.length > 0;
    const fallbackBatches: RankedBatch[] = [];
    if (hasExactMatches) {
      for (const term of fallbackTerms) {
        if (seenCounts.size >= limit) break;
        const documents = yield* searchDocuments(term, scope, limit);
        if (documents.length === 0) continue;
        fallbackBatches.push({ documents });
        for (const document of documents) {
          seenCounts.set(document.id, (seenCounts.get(document.id) ?? 0) + 1);
        }
      }
    } else {
      // 精确短语零命中时，并发拉取全部 fallback 词（上限 4 个），再按原词序累加交叉命中计数并融合。
      const termResults = yield* Effect.all(
        fallbackTerms.map((term) => searchDocuments(term, scope, limit)),
        { concurrency: fallbackTerms.length },
      );
      for (const documents of termResults) {
        let overlapped = 0;
        for (const count of seenCounts.values()) {
          if (count >= 2) overlapped += 1;
        }
        if (overlapped >= limit) break;
        if (documents.length === 0) continue;
        fallbackBatches.push({ documents });
        for (const document of documents) {
          seenCounts.set(document.id, (seenCounts.get(document.id) ?? 0) + 1);
        }
      }
    }

    if (fallbackBatches.length === 0) return exactDocuments.map(toAskSource);
    return fuseAskSearchDocuments([{ documents: exactDocuments, weight: 2 }, ...fallbackBatches], limit).map(toAskSource);
  });
}

import { createFileRoute } from "@tanstack/react-router";
import { Effect, Result, Schema } from "effect";

import { getEntryMarkdown } from "@/lib/entry-markdown.server";
import { NEGATIVE_CACHE_CONTROL, SAFE_ID_PATTERN } from "@/lib/page-cache";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const MARKDOWN_CACHE_CONTROL = "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";
const MARKDOWN_CACHE_TTL_MS = 120_000;
const ALLOWED_KEYS = new Set(["type", "id"]);

const markdownQuerySchema = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(SAFE_ID_PATTERN)),
  type: Schema.Literals(["curation", "open-source", "ai-news"]),
});
const decodeMarkdownQuery = Schema.decodeUnknownResult(markdownQuerySchema);
const markdownResponseCache = new HttpResponseCache(256);

function badMarkdownResponse() {
  return Response.json(
    { error: "导出参数无效。" },
    { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
  );
}

function notFoundMarkdownResponse() {
  return Response.json(
    { error: "未找到对应的条目。" },
    { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 404 },
  );
}

export const Route = createFileRoute("/api/markdown")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = URL.parse(request.url);
        if (!url) return badMarkdownResponse();

        const rawParams: Record<string, string> = {};
        const seen = new Set<string>();
        for (const [key, value] of url.searchParams.entries()) {
          if (!ALLOWED_KEYS.has(key) || seen.has(key)) return badMarkdownResponse();
          seen.add(key);
          rawParams[key] = value;
        }

        const parsed = decodeMarkdownQuery(rawParams);
        if (Result.isFailure(parsed)) return badMarkdownResponse();

        const { id, type } = parsed.success;
        const cacheKey = `${type}:${id}`;
        const bypassCache = isHttpCacheDisabled();

        try {
          const payload = await markdownResponseCache.getOrFill(
            cacheKey,
            MARKDOWN_CACHE_TTL_MS,
            async () => {
              const entry = await Effect.runPromise(
                getEntryMarkdown({ id, type }),
                bypassCache ? { signal: request.signal } : undefined,
              );
              if (!entry) return null;
              return createCachedPayload(entry.markdown, {
                headers: {
                  "Cache-Control": MARKDOWN_CACHE_CONTROL,
                  "Content-Disposition": `inline; filename="${entry.filename}"`,
                  "Content-Type": "text/markdown; charset=utf-8",
                },
              });
            },
            { bypassCache },
          );
          if (request.signal.aborted) return new Response(null, { status: 499 });
          if (!payload) return notFoundMarkdownResponse();
          return buildCachedHttpResponse(request, payload);
        } catch (error) {
          if (request.signal.aborted) return new Response(null, { status: 499 });
          console.error("导出 Markdown 失败", error);
          return Response.json({ error: "暂时无法导出该条目。" }, { status: 500 });
        }
      },
    },
  },
});

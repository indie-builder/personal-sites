import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { getLlmsFullTxt } from "@/lib/llms-txt.server";
import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const LLMS_CACHE_CONTROL = "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";
const LLMS_CACHE_TTL_MS = 120_000;
const llmsFullCache = new HttpResponseCache(1);

export const Route = createFileRoute("/llms-full.txt")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size > 0) {
          return new Response("invalid query parameters", {
            status: 400,
            headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL },
          });
        }
        const bypassCache = isHttpCacheDisabled();
        const payload = await llmsFullCache.getOrFill(
          "llms-full-txt",
          LLMS_CACHE_TTL_MS,
          async () => {
            const text = await Effect.runPromise(
              getLlmsFullTxt(),
              bypassCache ? { signal: request.signal } : undefined,
            );
            return createCachedPayload(text, {
              headers: {
                "Cache-Control": LLMS_CACHE_CONTROL,
                "Content-Type": "text/plain; charset=utf-8",
              },
            });
          },
          { bypassCache },
        );
        if (!payload) return new Response("unavailable", { status: 500 });
        return buildCachedHttpResponse(request, payload);
      },
    },
  },
});

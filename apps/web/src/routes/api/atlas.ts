import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { getArchiveAtlas } from "@/lib/archive-atlas.server";
import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  isHttpCacheDisabled,
} from "@/server/http-cache";

const ATLAS_CACHE_CONTROL = "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";
const ATLAS_CACHE_TTL_MS = 60_000;
const atlasResponseCache = new HttpResponseCache(8);

function badAtlasRequest() {
  return Response.json(
    { error: "归档年鉴不接受查询参数。" },
    { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
  );
}

export const Route = createFileRoute("/api/atlas")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size > 0) return badAtlasRequest();

        const bypassCache = isHttpCacheDisabled();
        try {
          const payload = await atlasResponseCache.getOrFill(
            "atlas",
            ATLAS_CACHE_TTL_MS,
            async () => {
              const data = await Effect.runPromise(
                getArchiveAtlas(),
                bypassCache ? { signal: request.signal } : undefined,
              );
              return createCachedPayload(JSON.stringify(data), {
                headers: {
                  "Cache-Control": ATLAS_CACHE_CONTROL,
                  "Content-Type": "application/json",
                },
              });
            },
            { bypassCache },
          );
          if (request.signal.aborted) return new Response(null, { status: 499 });
          if (!payload) return Response.json({ error: "暂时无法读取归档年鉴。" }, { status: 500 });
          return buildCachedHttpResponse(request, payload);
        } catch (error) {
          if (request.signal.aborted) return new Response(null, { status: 499 });
          console.error("读取归档年鉴失败", error);
          return Response.json({ error: "暂时无法读取归档年鉴。" }, { status: 500 });
        }
      },
    },
  },
});

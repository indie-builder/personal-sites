import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { createHash, timingSafeEqual } from "node:crypto";

import { authorizeAiNewsCron, readAiNewsCronHealth } from "@/lib/ai-news-sync.server";
import { getPublicDatabase } from "@/lib/public-database";
import { readPublicDataHealth } from "@site/public-data/data-health/sqlite.mjs";
import { buildDataHealth } from "@site/public-data/data-health/status.mjs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

// curation.sqlite 随部署只读打包，进程生命周期内不变；按数据库实例缓存一次即可避免重复全表校验。
let publicDataHealthCache = new WeakMap<object, ReturnType<typeof readPublicDataHealth>>();

export function resetDataHealthCacheForTests() {
  publicDataHealthCache = new WeakMap();
}

function getCachedPublicDataHealth(database: ReturnType<typeof getPublicDatabase>) {
  const cached = publicDataHealthCache.get(database);
  if (cached) return cached;
  const measured = readPublicDataHealth(database);
  publicDataHealthCache.set(database, measured);
  return measured;
}

function extractBearerToken(request: Request) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice(7);
  return token.length > 0 ? token : null;
}

function sha256Digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function matchesHealthCheckToken(token: string) {
  const expected = process.env.HEALTH_CHECK_TOKEN?.trim();
  if (!expected) return false;
  return timingSafeEqual(sha256Digest(token), sha256Digest(expected));
}

export const Route = createFileRoute("/api/health/data")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const token = extractBearerToken(request);
        if (!token) {
          return Response.json({ error: "Unauthorized" }, { headers: NO_STORE_HEADERS, status: 401 });
        }
        try {
          const authorized = matchesHealthCheckToken(token)
            || await Effect.runPromise(authorizeAiNewsCron(token), { signal: request.signal });
          if (!authorized) {
            return Response.json({ error: "Unauthorized" }, { headers: NO_STORE_HEADERS, status: 401 });
          }
          const health = await Effect.runPromise(
            Effect.gen(function* () {
              const database = getPublicDatabase();
              return buildDataHealth({
                aiNews: yield* readAiNewsCronHealth(),
                commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
                publicData: getCachedPublicDataHealth(database),
              });
            }),
            { signal: request.signal },
          );
          return Response.json(health, {
            headers: NO_STORE_HEADERS,
            status: health.healthy ? 200 : 503,
          });
        } catch (error) {
          console.error("读取统一数据健康状态失败", error);
          return Response.json({ healthy: false }, { headers: NO_STORE_HEADERS, status: 503 });
        }
      },
    },
  },
});

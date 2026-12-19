import { Effect } from "effect";
import { attempt } from "@site/effect";
import "@tanstack/react-start/server-only";

import { getAdminSupabaseClient } from "@/lib/supabase.server";
import { syncAiNews } from "@site/public-data/ai-news/sync.mjs";
import { createSupabaseAiNewsStateStore } from "@site/public-data/ai-news/state.mjs";

const CRON_SECRET_PATTERN = /^[0-9a-f]{64}$/;
const CRON_HEALTH_CACHE_TTL_MS = 45_000;

type AiNewsCronHealth = {
  ageMinutes: number | null;
  healthy: boolean;
  lastStartedAt: string | null;
  lastSucceededAt: string | null;
  running: boolean;
};

let cachedCronHealth: { expiresAt: number; value: AiNewsCronHealth } | null = null;

export function resetAiNewsCronHealthCacheForTests() {
  cachedCronHealth = null;
}

function createAdminClient() {
  return getAdminSupabaseClient("每日动态同步只能在服务端运行。");
}

export function authorizeAiNewsCron(secret: string | null) {
  if (!secret || !CRON_SECRET_PATTERN.test(secret)) return Effect.succeed(false);
  return Effect.gen(function* () {
    const client = yield* attempt("ai-news.admin", createAdminClient);
    return yield* createSupabaseAiNewsStateStore(client).isAuthorized(secret);
  });
}

export function runAiNewsCron(backfill = false) {
  return Effect.gen(function* () {
    const client = yield* attempt("ai-news.admin", createAdminClient);
    return yield* syncAiNews({
      backfill,
      clientFactory: () => client,
      stateStore: createSupabaseAiNewsStateStore(client),
    });
  });
}

export function readAiNewsCronHealth() {
  return Effect.gen(function* () {
    const now = Date.now();
    if (cachedCronHealth && cachedCronHealth.expiresAt > now) return cachedCronHealth.value;
    const client = yield* attempt("ai-news.admin", createAdminClient);
    const health = yield* createSupabaseAiNewsStateStore(client).health();
    const value: AiNewsCronHealth = {
      ageMinutes: health.ageMinutes,
      healthy: health.healthy,
      lastStartedAt: health.lastStartedAt ?? null,
      lastSucceededAt: health.lastSucceededAt ?? null,
      running: health.running,
    };
    cachedCronHealth = { expiresAt: now + CRON_HEALTH_CACHE_TTL_MS, value };
    return value;
  });
}

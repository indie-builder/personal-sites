// @vitest-environment node
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { health, isAuthorized, publicHealth, sharedDatabase } = vi.hoisted(() => ({
  health: vi.fn(),
  isAuthorized: vi.fn(),
  publicHealth: vi.fn(),
  sharedDatabase: { tag: "singleton-db" },
}));
vi.mock("@/lib/supabase.server", () => ({ getAdminSupabaseClient: () => ({}) }));
vi.mock("@site/public-data/ai-news/state.mjs", () => ({
  createSupabaseAiNewsStateStore: () => ({ health, isAuthorized }),
}));
vi.mock("@/lib/public-database", () => ({ getPublicDatabase: () => sharedDatabase }));
vi.mock("@site/public-data/data-health/sqlite.mjs", () => ({ readPublicDataHealth: publicHealth }));

const publicEvidence = () => ({
  askDocuments: 3, askSearchableDocuments: 1, askFts: 1, askMissingFts: 0, askOrphanFts: 0,
  askMissingPostings: 0, askExtraPostings: 0, quickCheck: "ok",
  curation: {
    x: { count: 1, latestAt: new Date().toISOString(), sync: {
      status: "succeeded", lastStartedAt: new Date().toISOString(), lastFinishedAt: new Date().toISOString(), lastSucceededAt: new Date().toISOString(),
    } },
    douyin: { count: 1, latestAt: new Date().toISOString() },
  },
  openSource: { count: 1, latestAt: new Date().toISOString() },
});

const { resetAiNewsCronHealthCacheForTests } = await import("@/lib/ai-news-sync.server");
const { resetDataHealthCacheForTests, Route } = await import("@/src/routes/api/health/data");
// vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
const GET = (Route.options.server!.handlers as {
  GET: (ctx: { request: Request }) => Response | Promise<Response>;
}).GET;

const HEALTH_TOKEN = "health-check-secret-token";
const VALID_CRON_SECRET = "a".repeat(64);

function healthRequest(token: string | null = HEALTH_TOKEN) {
  const headers = token === null ? undefined : { Authorization: `Bearer ${token}` };
  return { request: new Request("http://localhost/api/health/data", { headers }) };
}

describe("unified data health", () => {
  const originalToken = process.env.HEALTH_CHECK_TOKEN;

  beforeEach(() => {
    process.env.HEALTH_CHECK_TOKEN = HEALTH_TOKEN;
    resetDataHealthCacheForTests();
    resetAiNewsCronHealthCacheForTests();
    health.mockReset();
    isAuthorized.mockReset().mockReturnValue(Effect.succeed(false));
    publicHealth.mockReset().mockImplementation(publicEvidence);
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalToken === undefined) delete process.env.HEALTH_CHECK_TOKEN;
    else process.env.HEALTH_CHECK_TOKEN = originalToken;
  });

  it("rejects missing, malformed, and invalid Bearer tokens with 401 before touching Supabase or SQLite", async () => {
    const missing = await GET(healthRequest(null));
    expect(missing.status).toBe(401);
    expect(missing.headers.get("cache-control")).toBe("no-store");

    const nonHex = await GET(healthRequest("random-not-64-hex-token"));
    expect(nonHex.status).toBe(401);
    expect(nonHex.headers.get("cache-control")).toBe("no-store");
    // 非 64 位十六进制密钥必须在预检阶段直接拦截，不能触发 Supabase 查询。
    expect(isAuthorized).not.toHaveBeenCalled();

    const wrongHex = await GET(healthRequest(VALID_CRON_SECRET));
    expect(wrongHex.status).toBe(401);
    expect(isAuthorized).toHaveBeenCalledWith(VALID_CRON_SECRET);
    expect(publicHealth).not.toHaveBeenCalled();
    expect(health).not.toHaveBeenCalled();
  });

  it("accepts a valid 64-hex AI news cron secret when HEALTH_CHECK_TOKEN is unset", async () => {
    delete process.env.HEALTH_CHECK_TOKEN;
    isAuthorized.mockReturnValue(Effect.succeed(true));
    health.mockReturnValue(Effect.succeed({
      ageMinutes: 1, healthy: true, lastSucceededAt: new Date().toISOString(), running: false,
    }));

    const response = await GET(healthRequest(VALID_CRON_SECRET));
    expect(response.status).toBe(200);
    expect(isAuthorized).toHaveBeenCalledWith(VALID_CRON_SECRET);
  });

  it("memoizes readPublicDataHealth per database instance and caches cron health for 45s", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T00:00:00.000Z"));
    health.mockReturnValue(Effect.succeed({
      ageMinutes: 1, healthy: true, lastSucceededAt: new Date().toISOString(), running: false,
    }));

    expect((await GET(healthRequest())).status).toBe(200);
    expect((await GET(healthRequest())).status).toBe(200);
    expect(publicHealth).toHaveBeenCalledTimes(1);
    expect(health).toHaveBeenCalledTimes(1);
    expect(isAuthorized).not.toHaveBeenCalled();

    vi.advanceTimersByTime(45_001);
    expect((await GET(healthRequest())).status).toBe(200);
    expect(publicHealth).toHaveBeenCalledTimes(1);
    expect(health).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])("reports AI news health %s without exposing internal synchronization errors", async (healthy) => {
    health.mockReturnValue(Effect.succeed({
      ageMinutes: healthy ? 1 : 25,
      healthy,
      lastError: "database connection failed with internal details",
      lastStartedAt: null,
      lastSucceededAt: new Date().toISOString(),
      running: false,
    }));
    const response = await GET(healthRequest());
    const body = await response.json();
    expect(response.status).toBe(healthy ? 200 : 503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({ healthy, aiNews: { healthy, ageMinutes: healthy ? 1 : 25 } });
    expect(body.aiNews).not.toHaveProperty("lastError");
    expect(JSON.stringify(body)).not.toContain("internal details");
  });

  it.each(["askMissingPostings", "askExtraPostings"] as const)("returns 503 for %s even when document counts align", async (field) => {
    health.mockReturnValue(Effect.succeed({
      ageMinutes: 1, healthy: true, lastSucceededAt: new Date().toISOString(), running: false,
    }));
    publicHealth.mockReturnValue({ ...publicEvidence(), [field]: 1 });
    const response = await GET(healthRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.askIndex).toMatchObject({
      documents: 3, searchableDocuments: 1, fts: 1, missingFts: 0, orphanFts: 0, healthy: false,
      [field === "askMissingPostings" ? "missingPostings" : "extraPostings"]: 1,
    });
    expect(body.warnings.join("\n")).toContain("词项位置");
  });

  it.each(["succeeded", "failed", "unknown", "overdue"])("separates stale X content from sync %s", async (state) => {
    health.mockReturnValue(Effect.succeed({
      ageMinutes: 1, healthy: true, lastSucceededAt: new Date().toISOString(), running: false,
    }));
    const evidence = publicEvidence();
    publicHealth.mockReturnValue({ ...evidence, curation: { ...evidence.curation, x: {
      ...evidence.curation.x, latestAt: "2020-01-01T00:00:00.000Z",
      sync: state === "unknown" ? null : {
        ...evidence.curation.x.sync,
        status: state === "failed" ? "failed" : "succeeded",
        lastSucceededAt: state === "overdue" ? "2020-01-01T00:00:00.000Z" : new Date().toISOString(),
      },
    } } });
    const response = await GET(healthRequest());
    const body = await response.json();
    expect(response.status).toBe(state === "succeeded" ? 200 : 503);
    expect(body.curation.x.freshness).toBe("stale");
    expect(body.curation.x.sync.status).toBe(state === "overdue" ? "succeeded" : state);
    expect(body.warnings.join("\n")).toContain("内容");
  });

  it("returns only public failure state when SQLite health cannot be read", async () => {
    health.mockReturnValue(Effect.succeed({ healthy: true }));
    publicHealth.mockImplementation(() => { throw new Error("internal SQLite details"); });
    const response = await GET(healthRequest());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ healthy: false });
  });

  it("returns only public failure state when health cannot be read", async () => {
    health.mockReturnValue(Effect.fail(new Error("internal details")));
    const response = await GET(healthRequest());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ healthy: false });
  });
});

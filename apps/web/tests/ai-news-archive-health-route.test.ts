// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAiNewsArchive, readMetadata } = vi.hoisted(() => ({
  getAiNewsArchive: vi.fn(),
  readMetadata: vi.fn(),
}));
vi.mock("@/lib/ai-news-archive.server", () => ({ getAiNewsArchive }));
vi.mock("@site/public-data/ai-news/archive.mjs", () => ({ archiveMetadata: readMetadata }));

import { Route } from "../src/routes/api/health/ai-news/archive";

const GET = (Route.options.server!.handlers as {
  GET: (ctx: { request: Request }) => Response | Promise<Response>;
}).GET;

describe("ai-news archive health route", () => {
  beforeEach(() => {
    getAiNewsArchive.mockReset().mockReturnValue({ tag: "archive-db" });
    readMetadata.mockReset();
  });

  it("rejects non-empty query parameters with 400 and short public cache", async () => {
    const response = await GET({
      request: new Request("http://localhost/api/health/ai-news/archive?v=1"),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
    expect(await response.json()).toEqual({ error: "Unsupported query parameters." });
    expect(getAiNewsArchive).not.toHaveBeenCalled();
  });

  it("returns 200 with public CDN caching when archive metadata is present", async () => {
    const metadata = { capturedAt: "2026-12-19T00:00:00.000Z", cutoff: "2026-12-12T00:00:00.000Z", digest: "abc", rowCount: 42 };
    readMetadata.mockReturnValue(metadata);

    const response = await GET({
      request: new Request("http://localhost/api/health/ai-news/archive"),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=300, stale-while-revalidate=600");
    expect(await response.json()).toEqual(metadata);
  });

  it("returns 503 with no-store when archive metadata is unavailable", async () => {
    readMetadata.mockReturnValue(null);

    const response = await GET({
      request: new Request("http://localhost/api/health/ai-news/archive"),
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toBeNull();
  });
});

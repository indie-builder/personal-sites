import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { createPaginatedFeedRoute } from "../src/lib/paginated-route";

const readPage = vi.fn((offset: number, _limit: number) => Effect.succeed({ hasMore: offset < 100, items: [] }));
const GET = createPaginatedFeedRoute({ label: "测试版块", pageStep: 20, readPage });

function request(query: string) {
  return new Request(`http://localhost/api/test${query}`);
}

describe("createPaginatedFeedRoute", () => {
  it("serves pages at the fixed step with the public cache header", async () => {
    const response = await GET(request("?offset=0&limit=20"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=31536000, stale-while-revalidate=86400");
    expect(readPage).toHaveBeenLastCalledWith(0, 20);
  });

  it("accepts omitted offset/limit and valid step multiples up to maxOffset", async () => {
    expect((await GET(request(""))).status).toBe(200);
    expect(readPage).toHaveBeenLastCalledWith(0, 20);

    expect((await GET(request("?offset=10000"))).status).toBe(200);
    expect(readPage).toHaveBeenLastCalledWith(10000, 20);
  });

  it("rejects unknown params, duplicate params, non-step offsets, non-canonical numbers, and mismatched limits with cached 400", async () => {
    const callsBefore = readPage.mock.calls.length;
    for (const query of [
      "?cb=1",
      "?offset=0&cb=1",
      "?offset=0&offset=0",
      "?limit=20&limit=20",
      "?offset=37",
      "?offset=00",
      "?offset=+20",
      "?limit=30",
      "?limit=999",
      "?limit=0",
      "?limit=abc",
      "?offset=10001",
    ]) {
      const response = await GET(request(query));

      expect(response.status, query).toBe(400);
      expect(response.headers.get("cache-control"), query).toBe("public, s-maxage=60");
      await expect(response.json()).resolves.toEqual({ error: "分页参数无效。" });
    }
    expect(readPage).toHaveBeenCalledTimes(callsBefore);
  });

  it("enforces realistic history cap when maxOffset is configured", async () => {
    const history = createPaginatedFeedRoute({
      label: "每日动态",
      maxOffset: 20_000,
      pageStep: 50,
      readPage,
    });
    expect((await history(request("?offset=12500&limit=50"))).status).toBe(200);
    expect(readPage).toHaveBeenLastCalledWith(12500, 50);
    expect((await history(request("?offset=12537"))).status).toBe(400);
    expect((await history(request("?offset=20050"))).status).toBe(400);
  });

  it("allows declared extra query keys while still rejecting undeclared or duplicate ones", async () => {
    const tagged = createPaginatedFeedRoute({
      allowedParams: ["tag"],
      label: "带标签版块",
      pageStep: 20,
      readPage,
    });
    expect((await tagged(request("?tag=foo&offset=20"))).status).toBe(200);
    expect((await tagged(request("?tag=foo&cb=1"))).status).toBe(400);
    expect((await tagged(request("?tag=foo&tag=bar"))).status).toBe(400);
  });

  it("reports read failures with the section label in a JSON 500", async () => {
    const failing = createPaginatedFeedRoute({
      label: "测试版块",
      pageStep: 20,
      readPage: () => Effect.fail(new Error("db down")),
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await failing(request(""));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "暂时无法加载更多测试版块。" });
    expect(errorSpy).toHaveBeenCalledWith("读取测试版块分页失败", expect.any(Error));
    errorSpy.mockRestore();
  });
});

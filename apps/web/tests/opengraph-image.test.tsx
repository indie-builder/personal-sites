import { afterEach, describe, expect, it, vi } from "vitest";

import { Route } from "../src/routes/opengraph-image";

// vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
const GET = (Route.options.server!.handlers as { GET: (ctx: { request: Request }) => Response | Promise<Response> }).GET;

afterEach(() => vi.restoreAllMocks());

describe("opengraph-image route", () => {
  it("serves the pre-generated site share card PNG with memoized ETag and zero network access", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network disabled"));

    const first = await GET({ request: new Request("http://localhost/opengraph-image") });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=31536000, stale-while-revalidate=604800");
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    const firstBody = new Uint8Array(await first.arrayBuffer());
    expect(firstBody.byteLength).toBeGreaterThan(0);
    expect([...firstBody.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const second = await GET({ request: new Request("http://localhost/opengraph-image") });
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).toBe(etag);
    const secondBody = new Uint8Array(await second.arrayBuffer());
    expect(secondBody).toEqual(firstBody);

    const notModified = await GET({
      request: new Request("http://localhost/opengraph-image", { headers: { "if-none-match": etag! } }),
    });
    expect(notModified.status).toBe(304);

    const externalCalls = fetchSpy.mock.calls.filter(([input]) => /^https?:/u.test(String(input)));
    expect(externalCalls).toEqual([]);
  });

  it("rejects query parameters with cached 400", async () => {
    const response = await GET({ request: new Request("http://localhost/opengraph-image?cb=123") });
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
  });
});

import { Resvg } from "@resvg/resvg-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Route } from "../src/routes/opengraph-image";

// vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
const GET = (Route.options.server!.handlers as { GET: (ctx: { request: Request }) => Response | Promise<Response> }).GET;

afterEach(() => vi.restoreAllMocks());

describe("opengraph-image route", () => {
  it("renders the site share card as PNG once and memoizes subsequent responses without network access", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network disabled"));
    const renderSpy = vi.spyOn(Resvg.prototype, "render");

    const first = await GET({ request: new Request("http://localhost/opengraph-image") });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    const firstBody = new Uint8Array(await first.arrayBuffer());
    expect(firstBody.byteLength).toBeGreaterThan(0);

    const second = await GET({ request: new Request("http://localhost/opengraph-image") });
    expect(second.status).toBe(200);
    const secondBody = new Uint8Array(await second.arrayBuffer());
    expect(secondBody).toEqual(firstBody);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    const externalCalls = fetchSpy.mock.calls.filter(([input]) => /^https?:/u.test(String(input)));
    expect(externalCalls).toEqual([]);
  });

  it("rejects query parameters with cached 400", async () => {
    const response = await GET({ request: new Request("http://localhost/opengraph-image?cb=123") });
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
  });
});

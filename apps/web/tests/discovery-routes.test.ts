// @vitest-environment node
import { Effect } from "effect";
import { io } from "@site/effect";
import { afterEach, describe, expect, it, vi } from "vitest";

const getSitemapRecordsMock = vi.fn<() => Effect.Effect<Array<{ lastModified: string | null; url: string }>, Error>>(() =>
  Effect.succeed([
    { lastModified: "2026-09-29T00:00:00.000Z", url: "https://default-coder.lovemyrmb.cn/ai-news/a&b" },
  ]),
);
const getFeedItemsMock = vi.fn<
  () => Effect.Effect<Array<{ description: string; publishedAt: string | null; title: string; url: string }>, Error>
>(() =>
  Effect.succeed([
    {
      description: "测试摘要 <tag>",
      publishedAt: "2026-09-29T00:00:00.000Z",
      title: "测试标题 & 说明",
      url: "https://default-coder.lovemyrmb.cn/curation/item?a=1&b=<2>",
    },
  ]),
);

vi.mock("@/lib/discovery.server", () => ({
  getFeedItems: getFeedItemsMock,
  getSitemapRecords: getSitemapRecordsMock,
}));

const sitemapRoute = await import("../src/routes/sitemap[.]xml");
const feedRoute = await import("../src/routes/feed[.]xml");

type RouteHandler = (ctx: { request: Request }) => Response | Promise<Response>;
const sitemapGet = (sitemapRoute.Route.options.server!.handlers as { GET: RouteHandler }).GET;
const feedGet = (feedRoute.Route.options.server!.handlers as { GET: RouteHandler }).GET;

afterEach(() => {
  vi.clearAllMocks();
});

describe("discovery routes (/sitemap.xml and /feed.xml)", () => {
  it("rejects query parameters on /sitemap.xml and /feed.xml with cached 400", async () => {
    const sitemapRes = await sitemapGet({ request: new Request("http://localhost/sitemap.xml?cb=1") });
    expect(sitemapRes.status).toBe(400);
    expect(sitemapRes.headers.get("cache-control")).toBe("public, s-maxage=60");
    expect(getSitemapRecordsMock).not.toHaveBeenCalled();

    const feedRes = await feedGet({ request: new Request("http://localhost/feed.xml?cb=1") });
    expect(feedRes.status).toBe(400);
    expect(feedRes.headers.get("cache-control")).toBe("public, s-maxage=60");
    expect(getFeedItemsMock).not.toHaveBeenCalled();
  });

  it("renders XML-escaped URLs in /sitemap.xml and /feed.xml", async () => {
    const sitemapRes = await sitemapGet({ request: new Request("http://localhost/sitemap.xml") });
    expect(sitemapRes.status).toBe(200);
    expect(sitemapRes.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    const sitemapXml = await sitemapRes.text();
    expect(sitemapXml).toContain("<loc>https://default-coder.lovemyrmb.cn/ai-news/a&amp;b</loc>");

    const feedRes = await feedGet({ request: new Request("http://localhost/feed.xml") });
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    const feedXml = await feedRes.text();
    expect(feedXml).toContain("<link>https://default-coder.lovemyrmb.cn/curation/item?a=1&amp;b=&lt;2&gt;</link>");
    expect(feedXml).toContain('<guid isPermaLink="true">https://default-coder.lovemyrmb.cn/curation/item?a=1&amp;b=&lt;2&gt;</guid>');
  });

  it("propagates request.signal to Effect execution", async () => {
    const abortedSignals: boolean[] = [];
    const pendingEffect = () =>
      io("test.abort", (signal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            abortedSignals.push(signal.aborted);
            reject(new DOMException("aborted", "AbortError"));
          }, { once: true });
        }),
      );

    getSitemapRecordsMock.mockImplementationOnce(pendingEffect);
    const sitemapController = new AbortController();
    const sitemapPending = sitemapGet({
      request: new Request("http://localhost/sitemap.xml", { signal: sitemapController.signal }),
    });
    sitemapController.abort();
    await expect(sitemapPending).rejects.toThrow();

    getFeedItemsMock.mockImplementationOnce(pendingEffect);
    const feedController = new AbortController();
    const feedPending = feedGet({
      request: new Request("http://localhost/feed.xml", { signal: feedController.signal }),
    });
    feedController.abort();
    await expect(feedPending).rejects.toThrow();

    expect(abortedSignals).toEqual([true, true]);
  });
});

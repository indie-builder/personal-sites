// @vitest-environment node
import { io } from "@site/effect";
import Database from "better-sqlite3";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

const getFeedItemsMock = vi.fn<
  () => Effect.Effect<Array<{ description: string; publishedAt: string | null; title: string; url: string }>, Error>
>(() =>
  Effect.succeed([
    {
      description: "测试摘要内容",
      publishedAt: "2026-12-18T12:00:00.000Z",
      title: "测试标题",
      url: "https://default-coder.lovemyrmb.cn/curation/demo-id",
    },
  ]),
);

vi.mock("@/lib/discovery.server", () => ({
  getFeedItems: getFeedItemsMock,
}));

const llmsRoute = await import("../src/routes/llms[.]txt");
const llmsFullRoute = await import("../src/routes/llms-full[.]txt");
const feedJsonRoute = await import("../src/routes/feed[.]json");
const markdownRoute = await import("../src/routes/api/markdown");

type RouteHandler = (ctx: { request: Request }) => Response | Promise<Response>;
const llmsGet = (llmsRoute.Route.options.server!.handlers as { GET: RouteHandler }).GET;
const llmsFullGet = (llmsFullRoute.Route.options.server!.handlers as { GET: RouteHandler }).GET;
const feedJsonGet = (feedJsonRoute.Route.options.server!.handlers as { GET: RouteHandler }).GET;
const markdownGet = (markdownRoute.Route.options.server!.handlers as { GET: RouteHandler }).GET;

const EXPECTED_CACHE_CONTROL = "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";
const EXPECTED_NEGATIVE_CACHE = "public, s-maxage=60";

const curationDb = new Database("data/curation.sqlite", { fileMustExist: true, readonly: true });
const aiNewsDb = new Database("data/ai-news.sqlite", { fileMustExist: true, readonly: true });

function parseFrontmatter(markdown: string): Record<string, unknown> {
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(markdown);
  expect(match).not.toBeNull();
  const data: Record<string, unknown> = {};
  for (const line of match![1]!.split("\n")) {
    const colonIndex = line.indexOf(": ");
    expect(colonIndex).toBeGreaterThan(0);
    const key = line.slice(0, colonIndex);
    const rawValue = line.slice(colonIndex + 2);
    data[key] = JSON.parse(rawValue);
  }
  return data;
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("AI discovery routes (/llms.txt, /llms-full.txt, /feed.json)", () => {
  it("rejects query parameters with cached 400", async () => {
    for (const [handler, path] of [
      [llmsGet, "/llms.txt?cb=1"],
      [llmsFullGet, "/llms-full.txt?a=1"],
      [feedJsonGet, "/feed.json?limit=10"],
    ] as const) {
      const response = await handler({ request: new Request(`http://localhost${path}`) });
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe(EXPECTED_NEGATIVE_CACHE);
    }
    expect(getFeedItemsMock).not.toHaveBeenCalled();
  });

  it("serves /llms.txt with sections, machine endpoints, open-source list, and ETag/304", async () => {
    const sampleOs = curationDb
      .prepare("SELECT slug, json_extract(content_json, '$.repository') AS repo FROM open_source_items ORDER BY display_rank ASC LIMIT 1")
      .get() as { repo: string; slug: string };

    const response = await llmsGet({ request: new Request("http://localhost/llms.txt") });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe(EXPECTED_CACHE_CONTROL);
    const etag = response.headers.get("etag");
    expect(etag).toBeTruthy();

    const body = await response.text();
    expect(body).toContain("# 陈远 · 小站");
    for (const section of ["/ai-news", "/curation", "/prompts", "/design", "/douyin", "/open-source"]) {
      expect(body).toContain(section);
    }
    for (const endpoint of [
      "/feed.xml",
      "/feed.json",
      "/sitemap.xml",
      "/llms-full.txt",
      "/api/search",
      "/api/atlas",
      "/api/markdown",
      "/api/mcp",
    ]) {
      expect(body).toContain(endpoint);
    }
    expect(body).toContain(sampleOs.repo);
    expect(body).toContain(`/open-source/${encodeURIComponent(sampleOs.slug)}`);

    const notModified = await llmsGet({
      request: new Request("http://localhost/llms.txt", { headers: { "if-none-match": etag! } }),
    });
    expect(notModified.status).toBe(304);
  });

  it("serves /llms-full.txt extending /llms.txt with open-source notes, curation items, and prompts", async () => {
    const compact = await (await llmsGet({ request: new Request("http://localhost/llms.txt") })).text();
    const response = await llmsFullGet({ request: new Request("http://localhost/llms-full.txt") });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe(EXPECTED_CACHE_CONTROL);
    const etag = response.headers.get("etag");
    expect(etag).toBeTruthy();

    const body = await response.text();
    expect(body.startsWith(compact.trimEnd())).toBe(true);
    expect(body).toContain("## 开源关注详注");
    expect(body).toContain("个人笔记：");
    expect(body).toContain("## 最新每日关注（40 条）");
    expect(body).toContain("## 最新提示词（20 条）");

    const sampleOs = curationDb
      .prepare("SELECT json_extract(content_json, '$.personalNote') AS note FROM open_source_items ORDER BY display_rank ASC LIMIT 1")
      .get() as { note: string };
    expect(body).toContain(sampleOs.note.trim());

    const notModified = await llmsFullGet({
      request: new Request("http://localhost/llms-full.txt", { headers: { "if-none-match": etag! } }),
    });
    expect(notModified.status).toBe(304);
  });

  it("serves JSON Feed 1.1 on /feed.json with ETag/304 and abort propagation", async () => {
    const response = await feedJsonGet({ request: new Request("http://localhost/feed.json") });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/feed+json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe(EXPECTED_CACHE_CONTROL);
    const etag = response.headers.get("etag");
    expect(etag).toBeTruthy();

    const feed = (await response.json()) as {
      feed_url: string;
      home_page_url: string;
      items: Array<{ date_published?: string; id: string; summary: string; title: string; url: string }>;
      title: string;
      version: string;
    };
    expect(feed.version).toBe("https://jsonfeed.org/version/1.1");
    expect(feed.feed_url).toBe("https://default-coder.lovemyrmb.cn/feed.json");
    expect(feed.home_page_url).toBe("https://default-coder.lovemyrmb.cn");
    expect(feed.items).toEqual([
      {
        content_text: "测试摘要内容",
        date_published: "2026-12-18T12:00:00.000Z",
        id: "https://default-coder.lovemyrmb.cn/curation/demo-id",
        summary: "测试摘要内容",
        title: "测试标题",
        url: "https://default-coder.lovemyrmb.cn/curation/demo-id",
      },
    ]);

    const notModified = await feedJsonGet({
      request: new Request("http://localhost/feed.json", { headers: { "if-none-match": etag! } }),
    });
    expect(notModified.status).toBe(304);

    let aborted = false;
    getFeedItemsMock.mockImplementationOnce(() =>
      io("test.abort", (signal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = signal.aborted;
            reject(new DOMException("aborted", "AbortError"));
          }, { once: true });
        }),
      ),
    );
    const controller = new AbortController();
    const pending = feedJsonGet({
      request: new Request("http://localhost/feed.json", { signal: controller.signal }),
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(aborted).toBe(true);
  });
});

describe("/api/markdown", () => {
  it("rejects invalid, missing, duplicate, or unexpected query parameters with 400", async () => {
    const invalidUrls = [
      "/api/markdown",
      "/api/markdown?type=curation",
      "/api/markdown?id=abc",
      "/api/markdown?type=unknown&id=abc",
      "/api/markdown?type=curation&id=../etc",
      "/api/markdown?type=curation&id=abc&extra=1",
      "/api/markdown?type=curation&type=open-source&id=abc",
      `/api/markdown?type=curation&id=${"a".repeat(65)}`,
    ];
    for (const path of invalidUrls) {
      const response = await markdownGet({ request: new Request(`http://localhost${path}`) });
      expect(response.status, path).toBe(400);
      expect(response.headers.get("cache-control")).toBe(EXPECTED_NEGATIVE_CACHE);
    }
  });

  it("returns 404 with negative cache for missing valid IDs", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    for (const type of ["curation", "open-source", "ai-news"] as const) {
      const response = await markdownGet({
        request: new Request(`http://localhost/api/markdown?type=${type}&id=nonexistent-entry-id-000`),
      });
      expect(response.status, type).toBe(404);
      expect(response.headers.get("cache-control")).toBe(EXPECTED_NEGATIVE_CACHE);
    }
  });

  it("exports real curation item as Markdown with valid YAML frontmatter and ETag/304", async () => {
    const row = curationDb
      .prepare("SELECT id, json_extract(content_json, '$.title') AS title FROM curation_items WHERE json_extract(content_json, '$.source.platform') = 'x' LIMIT 1")
      .get() as { id: string; title: string };

    const response = await markdownGet({
      request: new Request(`http://localhost/api/markdown?type=curation&id=${encodeURIComponent(row.id)}`),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe(EXPECTED_CACHE_CONTROL);
    const etag = response.headers.get("etag");
    expect(etag).toBeTruthy();

    const body = await response.text();
    const frontmatter = parseFrontmatter(body);
    expect(frontmatter.title).toBe(row.title);
    expect(frontmatter.type).toBe("curation");
    expect(frontmatter.id).toBe(row.id);
    expect(frontmatter.url).toBe(`https://default-coder.lovemyrmb.cn/curation/${encodeURIComponent(row.id)}`);
    expect(body).toContain("## 摘要");
    expect(body).toContain("## 原文摘录");
    expect(body).toContain("## 分析");

    const notModified = await markdownGet({
      request: new Request(`http://localhost/api/markdown?type=curation&id=${encodeURIComponent(row.id)}`, {
        headers: { "if-none-match": etag! },
      }),
    });
    expect(notModified.status).toBe(304);
  });

  it("exports real open-source item with personal note and parsed markdown", async () => {
    const row = curationDb
      .prepare("SELECT slug, json_extract(content_json, '$.repository') AS repo, json_extract(content_json, '$.personalNote') AS note FROM open_source_items ORDER BY display_rank ASC LIMIT 1")
      .get() as { note: string; repo: string; slug: string };

    const response = await markdownGet({
      request: new Request(`http://localhost/api/markdown?type=open-source&id=${encodeURIComponent(row.slug)}`),
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    const frontmatter = parseFrontmatter(body);
    expect(frontmatter.title).toBe(row.repo);
    expect(frontmatter.type).toBe("open-source");
    expect(frontmatter.id).toBe(row.slug);
    expect(body).toContain("## 个人笔记");
    expect(body).toContain(row.note.trim());
    expect(body).toContain("## 文档内容");
  });

  it("exports archived ai-news item gracefully when Supabase env is unset", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    const row = aiNewsDb
      .prepare("SELECT id, json_extract(content, '$.title') AS title FROM items ORDER BY published_at DESC LIMIT 1")
      .get() as { id: string; title: string };

    const response = await markdownGet({
      request: new Request(`http://localhost/api/markdown?type=ai-news&id=${encodeURIComponent(row.id)}`),
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    const frontmatter = parseFrontmatter(body);
    expect(frontmatter.title).toBe(row.title);
    expect(frontmatter.type).toBe("ai-news");
    expect(frontmatter.id).toBe(row.id);
    expect(body).toContain("## 摘要");
    expect(body).toContain("## 原文链接");
  });
});

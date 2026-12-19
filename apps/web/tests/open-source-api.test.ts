import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OpenSourceEntry } from "../src/lib/open-source-types";

type FakeRow = { content_json: string };

// 公共数据库是随部署打包的本地 sqlite；测试用假行模拟整表读取与按 slug 查询。
const fakeDb = {
  prepare: (_sql: string) => ({
    all: () => currentRows,
    get: (slug?: string) => currentRows.find((row) => (JSON.parse(row.content_json) as OpenSourceEntry).slug === slug),
  }),
};
let currentRows: FakeRow[] = [];

vi.mock("../src/lib/public-database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/public-database")>()),
  getPublicDatabase: () => fakeDb,
}));

function makeEntry(index: number, overrides: Partial<OpenSourceEntry> = {}): OpenSourceEntry {
  return {
    category: "agents",
    dimensions: ["coding-agent"],
    evidence: {
      checkedAt: `2026-08-${String((index % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
      kind: "repository",
      label: "仓库核读",
      note: "核读记录。",
      url: "https://github.com/example/repo",
    },
    personalNote: "个人判读。",
    repository: "example/repo",
    repositoryDefaultBranch: "main",
    repositoryUrl: "https://github.com/example/repo",
    slug: `repo-${index}`,
    sourceSummary: `仓库 ${index} 的摘要。`,
    status: "持续跟踪",
    type: "智能体",
    ...overrides,
  };
}

describe("open-source public API", () => {
  beforeEach(() => {
    currentRows = Array.from({ length: 25 }, (_, index) => ({
      content_json: JSON.stringify(makeEntry(index)),
    }));
  });

  afterEach(() => vi.restoreAllMocks());

  it("slices the curated list into { hasMore, items } pages", async () => {
    const { getOpenSourcePage } = await import("../src/lib/open-source");

    const firstPage = await Effect.runPromise(getOpenSourcePage());
    expect(firstPage.items).toHaveLength(20);
    expect(firstPage.hasMore).toBe(true);

    const lastPage = await Effect.runPromise(getOpenSourcePage(20, 20));
    expect(lastPage.items).toHaveLength(5);
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.items.every((item) => item.slug.startsWith("repo-"))).toBe(true);
  });

  it("serves pages through the shared feed skeleton with cache headers", async () => {
    const { Route } = await import("../src/routes/api/open-source");
    // vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
    const GET = (Route.options.server!.handlers as { GET: (ctx: { request: Request }) => Response | Promise<Response> }).GET;

    const response = await GET({ request: new Request("http://localhost/api/open-source?offset=0&limit=20") });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=31536000, stale-while-revalidate=86400");
    const body = (await response.json()) as { hasMore: boolean; items: Array<{ slug: string }> };
    expect(body.hasMore).toBe(true);
    expect(body.items).toHaveLength(20);
    expect(body.items[0]?.slug).toBe("repo-0");
  });

  it("rejects invalid pagination params before touching sqlite", async () => {
    const { Route } = await import("../src/routes/api/open-source");
    const GET = (Route.options.server!.handlers as { GET: (ctx: { request: Request }) => Response | Promise<Response> }).GET;

    const response = await GET({ request: new Request("http://localhost/api/open-source?limit=999") });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "分页参数无效。" });
  });
});

describe("open-source repository proxy hardening", () => {
  type RepoHandler = (ctx: { params: { slug: string }; request: Request }) => Response | Promise<Response>;

  beforeEach(() => {
    currentRows = [
      { content_json: JSON.stringify(makeEntry(0)) },
      { content_json: JSON.stringify(makeEntry(1, { repository: "../secret", slug: "bad-dotdot" })) },
      { content_json: JSON.stringify(makeEntry(2, { repository: "owner/..", slug: "bad-repo-dotdot" })) },
      { content_json: JSON.stringify(makeEntry(3, { repository: "./repo", slug: "bad-dot" })) },
    ];
  });

  afterEach(() => vi.restoreAllMocks());

  it("rejects unexpected query params on tree and file routes with cached 400", async () => {
    const treeRoute = await import("../src/routes/api/open-source/$slug/repository/tree");
    const fileRoute = await import("../src/routes/api/open-source/$slug/repository/file");
    const treeGet = (treeRoute.Route.options.server!.handlers as { GET: RepoHandler }).GET;
    const fileGet = (fileRoute.Route.options.server!.handlers as { GET: RepoHandler }).GET;
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const treeRes = await treeGet({
      params: { slug: "repo-0" },
      request: new Request("http://localhost/api/open-source/repo-0/repository/tree?cb=1"),
    });
    expect(treeRes.status).toBe(400);
    expect(treeRes.headers.get("cache-control")).toBe("public, s-maxage=60");

    for (const url of [
      "http://localhost/api/open-source/repo-0/repository/file",
      "http://localhost/api/open-source/repo-0/repository/file?path=",
      "http://localhost/api/open-source/repo-0/repository/file?path=README.md&cb=1",
      "http://localhost/api/open-source/repo-0/repository/file?path=README.md&path=OTHER.md",
    ]) {
      const fileRes = await fileGet({ params: { slug: "repo-0" }, request: new Request(url) });
      expect(fileRes.status).toBe(400);
      expect(fileRes.headers.get("cache-control")).toBe("public, s-maxage=60");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("adds negative caching on 404 and keeps 502 uncached", async () => {
    const fileRoute = await import("../src/routes/api/open-source/$slug/repository/file");
    const fileGet = (fileRoute.Route.options.server!.handlers as { GET: RepoHandler }).GET;

    const missingSlugRes = await fileGet({
      params: { slug: "unknown-repo" },
      request: new Request("http://localhost/api/open-source/unknown-repo/repository/file?path=README.md"),
    });
    expect(missingSlugRes.status).toBe(404);
    expect(missingSlugRes.headers.get("cache-control")).toBe("public, s-maxage=300");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("not found", { status: 404 }));
    const github404Res = await fileGet({
      params: { slug: "repo-0" },
      request: new Request("http://localhost/api/open-source/repo-0/repository/file?path=missing.md"),
    });
    expect(github404Res.status).toBe(404);
    expect(github404Res.headers.get("cache-control")).toBe("public, s-maxage=300");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("rate limited", { status: 403 }));
    const github502Res = await fileGet({
      params: { slug: "repo-0" },
      request: new Request("http://localhost/api/open-source/repo-0/repository/file?path=README.md"),
    });
    expect(github502Res.status).toBe(502);
    expect(github502Res.headers.get("cache-control")).toBeNull();
  });

  it("rejects oversized files via Content-Length pre-check before reading body", async () => {
    const fileRoute = await import("../src/routes/api/open-source/$slug/repository/file");
    const fileGet = (fileRoute.Route.options.server!.handlers as { GET: RepoHandler }).GET;
    const pull = vi.fn();
    const cancel = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
        headers: { "content-length": String(512 * 1024 + 1) },
        status: 200,
      }),
    );

    const response = await fileGet({
      params: { slug: "repo-0" },
      request: new Request("http://localhost/api/open-source/repo-0/repository/file?path=huge.bin"),
    });

    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=300");
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("stops streaming and returns cached 413 when body exceeds 512 KB without Content-Length", async () => {
    const fileRoute = await import("../src/routes/api/open-source/$slug/repository/file");
    const fileGet = (fileRoute.Route.options.server!.handlers as { GET: RepoHandler }).GET;
    let chunksPulled = 0;
    const cancel = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            chunksPulled += 1;
            controller.enqueue(new Uint8Array(256 * 1024));
          },
          cancel,
        }, { highWaterMark: 0 }),
        { status: 200 },
      ),
    );

    const response = await fileGet({
      params: { slug: "repo-0" },
      request: new Request("http://localhost/api/open-source/repo-0/repository/file?path=streamed.bin"),
    });

    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=300");
    // 256 KB + 256 KB = 512 KB, 3rd pull pushes over 512 KB and immediately cancels
    expect(chunksPulled).toBe(3);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("times out hanging GitHub requests after 10s with uncached 502", async () => {
    vi.useFakeTimers();
    try {
      const treeRoute = await import("../src/routes/api/open-source/$slug/repository/tree");
      const treeGet = (treeRoute.Route.options.server!.handlers as { GET: RepoHandler }).GET;
      vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
      );

      const pending = treeGet({
        params: { slug: "repo-0" },
        request: new Request("http://localhost/api/open-source/repo-0/repository/tree"),
      });
      await vi.advanceTimersByTimeAsync(10_000);
      const response = await pending;

      expect(response.status).toBe(502);
      expect(response.headers.get("cache-control")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["bad-dotdot", "bad-repo-dotdot", "bad-dot"])(
    "rejects dot/dotdot repository segments (%s) before calling GitHub",
    async (slug) => {
      const treeRoute = await import("../src/routes/api/open-source/$slug/repository/tree");
      const treeGet = (treeRoute.Route.options.server!.handlers as { GET: RepoHandler }).GET;
      const fetchMock = vi.spyOn(globalThis, "fetch");

      const response = await treeGet({
        params: { slug },
        request: new Request(`http://localhost/api/open-source/${slug}/repository/tree`),
      });

      expect(response.status).toBe(500);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

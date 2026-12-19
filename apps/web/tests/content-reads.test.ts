// @vitest-environment node
import { Effect, Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 单条内容读取不再有请求内记忆化：每次调用各自读一次库，结果由只读投影决定，重复读幂等。
// 计数断言锚定「没有请求级缓存层」，防止再引入一层假的请求记忆化。
const reads: string[] = [];
const serverFnRuntime = vi.hoisted(() => ({
  getAiNewsItem: vi.fn(),
  getAiNewsPage: vi.fn(),
  requestUrl: null as string | null,
  setResponseHeader: vi.fn(),
}));

vi.mock("../src/lib/public-database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/public-database")>();
  return {
    ...actual,
    getPublicDatabase: () => {
      reads.push("read");
      return actual.getPublicDatabase();
    },
  };
});

vi.mock("../src/lib/ai-news", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/ai-news")>()),
  getAiNewsItem: serverFnRuntime.getAiNewsItem,
  getAiNewsPage: serverFnRuntime.getAiNewsPage,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: (_options: unknown) => {
    let validator: ((input: unknown) => unknown) | undefined;
    let handler: (ctx: { data: unknown }) => unknown;
    const chain = {
      validator: (v: (input: unknown) => unknown) => {
        validator = v;
        return chain;
      },
      handler: (h: (ctx: { data: unknown }) => unknown) => {
        handler = h;
        return (input?: { data?: unknown }) =>
          handler({ data: validator ? validator(input?.data) : input?.data });
      },
    };
    return chain;
  },
}));

vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => {
    if (!serverFnRuntime.requestUrl) throw new Error("No StartEvent");
    return new Request(serverFnRuntime.requestUrl);
  },
  setResponseHeader: serverFnRuntime.setResponseHeader,
}));

const { getPublicDatabase } = await import("../src/lib/public-database");
const { findCurationItem } = await import("../src/lib/curation");
const { getOpenSourceEntry } = await import("../src/lib/open-source");
const {
  fetchAiNewsItem,
  fetchAiNewsPage,
  fetchCurationEntry,
  fetchCurationFeed,
  fetchDesignPage,
  fetchDouyinPage,
  fetchOpenSourceEntries,
  fetchOpenSourceEntry,
  fetchPromptsPage,
} = await import("../src/functions/content");

const curationIdRow = Schema.Struct({ id: Schema.String });
const openSourceSlugRow = Schema.Struct({ slug: Schema.String });
const curationId = Schema.decodeUnknownSync(curationIdRow)(
  getPublicDatabase().prepare("SELECT id FROM curation_items LIMIT 1").get(),
).id;
const openSourceSlug = Schema.decodeUnknownSync(openSourceSlugRow)(
  getPublicDatabase().prepare("SELECT slug FROM open_source_items LIMIT 1").get(),
).slug;

describe("内容单条读取", () => {
  it("剪报条目两次读取各自读库，返回同一投影内容", async () => {
    reads.length = 0;
    const [a, b] = await Promise.all([
      Effect.runPromise(findCurationItem(curationId)),
      Effect.runPromise(findCurationItem(curationId)),
    ]);
    expect(a).toMatchObject({ id: curationId });
    expect(a).toEqual(b);
    expect(reads).toHaveLength(2);
  });

  it("开源条目两次读取各自读库，返回同一投影内容", async () => {
    reads.length = 0;
    const [a, b] = await Promise.all([
      Effect.runPromise(getOpenSourceEntry(openSourceSlug)),
      Effect.runPromise(getOpenSourceEntry(openSourceSlug)),
    ]);
    expect(a).toMatchObject({ slug: openSourceSlug });
    expect(a).toEqual(b);
    expect(reads).toHaveLength(2);
  });

  it("标签统计与相邻索引在同库实例内只读一次库", async () => {
    const { getCurationNeighbors, getCurationTags, resetCurationCacheForTests } = await import("../src/lib/curation");
    resetCurationCacheForTests();
    reads.length = 0;
    await Effect.runPromise(getCurationTags());
    await Effect.runPromise(getCurationTags());
    expect(reads).toHaveLength(2); // 两次调用都取 db 引用做 WeakMap 查表，但只有首次执行 SQL 扫描。

    const first = await Effect.runPromise(getCurationNeighbors(curationId, "curation"));
    const second = await Effect.runPromise(getCurationNeighbors(curationId, "curation"));
    expect(first).toEqual(second);
  });

  it("无查询参数 SSR 页面对任意 query 返回带缓存的 308 规范重定向", async () => {
    const { redirectUnexpectedSearch } = await import("../src/lib/page-cache");
    expect(redirectUnexpectedSearch(new Request("http://localhost/ai-news"))).toBeNull();
    const redirected = redirectUnexpectedSearch(new Request("http://localhost/ai-news?cb=123"));
    expect(redirected?.status).toBe(308);
    expect(redirected?.headers.get("location")).toBe("/ai-news");
    expect(redirected?.headers.get("cache-control")).toBe("public, s-maxage=300");

    const allowed = { view: ["repository"] } as const;
    expect(redirectUnexpectedSearch(new Request("http://localhost/open-source/herdr?view=repository"), allowed)).toBeNull();
    const strippedExtra = redirectUnexpectedSearch(new Request("http://localhost/open-source/herdr?view=repository&cb=123"), allowed);
    expect(strippedExtra?.status).toBe(308);
    expect(strippedExtra?.headers.get("location")).toBe("/open-source/herdr?view=repository");
    const strippedInvalid = redirectUnexpectedSearch(new Request("http://localhost/open-source/herdr?view=other"), allowed);
    expect(strippedInvalid?.status).toBe(308);
    expect(strippedInvalid?.headers.get("location")).toBe("/open-source/herdr");
    const strippedDuplicate = redirectUnexpectedSearch(
      new Request("http://localhost/open-source/herdr?view=repository&view=other"),
      allowed,
    );
    expect(strippedDuplicate?.status).toBe(308);
    expect(strippedDuplicate?.headers.get("location")).toBe("/open-source/herdr?view=repository");
  });
});

describe("server functions 边界校验与缓存头", () => {
  beforeEach(() => {
    serverFnRuntime.requestUrl = "http://localhost/_serverFn/test";
    serverFnRuntime.setResponseHeader.mockReset();
    serverFnRuntime.getAiNewsPage.mockReset().mockReturnValue(Effect.succeed({ hasMore: false, items: [] }));
    serverFnRuntime.getAiNewsItem.mockReset().mockReturnValue(Effect.succeed(null));
  });

  it("拒绝非法分页、负数、非有限数、超长标签与非法 ID", () => {
    expect(() => fetchAiNewsPage({ data: { limit: 51, offset: 0 } })).toThrow();
    expect(() => fetchAiNewsPage({ data: { limit: -1, offset: 0 } })).toThrow();
    expect(() => fetchAiNewsPage({ data: { limit: Number.NaN, offset: 0 } })).toThrow();
    expect(() => fetchAiNewsPage({ data: { limit: 50, offset: 20_001 } })).toThrow();
    expect(() => fetchDesignPage({ data: { limit: -2, offset: 0 } })).toThrow();
    expect(() => fetchDouyinPage({ data: { limit: 21, offset: 0 } })).toThrow();
    expect(() => fetchCurationFeed({ data: { limit: 20, offset: 0, tag: "a".repeat(41) } })).toThrow();
    expect(() => fetchPromptsPage({ data: { limit: 20, offset: 0, tag: "   " } })).toThrow();
    expect(() => fetchAiNewsItem({ data: { id: "bad/id" } })).toThrow();
    expect(() => fetchOpenSourceEntry({ data: { slug: "../etc/passwd" } })).toThrow();
    expect(() => fetchCurationEntry({ data: { context: "curation", id: "" } })).toThrow();
  });

  it("为 /_serverFn/* 响应设置 Cache-Control 并隐藏内部 Supabase 错误细节", async () => {
    await fetchAiNewsPage({ data: { limit: 50, offset: 0 } });
    expect(serverFnRuntime.setResponseHeader).toHaveBeenLastCalledWith(
      "Cache-Control",
      "public, s-maxage=300, stale-while-revalidate=86400",
    );

    await fetchOpenSourceEntries();
    expect(serverFnRuntime.setResponseHeader).toHaveBeenLastCalledWith(
      "Cache-Control",
      "public, max-age=60, s-maxage=31536000, stale-while-revalidate=86400",
    );

    await fetchAiNewsItem({ data: { id: "missing-item" } });
    expect(serverFnRuntime.setResponseHeader).toHaveBeenLastCalledWith("Cache-Control", "public, s-maxage=60");

    // SSR 路径上未命中条目同样写入 60s 负向缓存；命中列表则不覆写页面自身的 route headers。
    serverFnRuntime.setResponseHeader.mockReset();
    serverFnRuntime.requestUrl = "http://localhost/ai-news/missing-item";
    await fetchAiNewsItem({ data: { id: "missing-item" } });
    expect(serverFnRuntime.setResponseHeader).toHaveBeenLastCalledWith("Cache-Control", "public, s-maxage=60");

    serverFnRuntime.setResponseHeader.mockReset();
    serverFnRuntime.requestUrl = "http://localhost/";
    await fetchAiNewsPage({ data: { limit: 50, offset: 0 } });
    expect(serverFnRuntime.setResponseHeader).not.toHaveBeenCalled();

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    serverFnRuntime.getAiNewsPage.mockReturnValueOnce(
      Effect.fail(new Error("supabase postgres internal host 10.0.0.1 failed")),
    );
    await expect(fetchAiNewsPage({ data: { limit: 50, offset: 0 } })).rejects.toThrow("暂时无法读取每日动态。");
    errorSpy.mockRestore();
  });
});

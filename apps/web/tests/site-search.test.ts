import { Effect, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server-only", () => ({}));
vi.mock("@/lib/ai-news", () => ({
  searchAiNewsDocuments: vi.fn(),
}));

const { searchAiNewsDocuments } = await import("@/lib/ai-news");
const searchAiNewsDocumentsMock = vi.mocked(searchAiNewsDocuments);

const { getAiNewsArchive } = await import("../src/lib/ai-news-archive.server");
const { getCurationPage, getDesignCurationPage, getDouyinCurationPage, getPromptsCurationPage, PROMPT_TAG } =
  await import("../src/lib/curation");
const { getOpenSourceListEntries } = await import("../src/lib/open-source");
const { searchSiteArchive } = await import("../src/lib/site-search.server");
const { Route } = await import("../src/routes/api/search");

const GET = (Route.options.server!.handlers as { GET: (ctx: { request: Request }) => Response | Promise<Response> }).GET;

const archiveRowSchema = Schema.Struct({
  content: Schema.String,
  id: Schema.String,
});
const archiveTitleSchema = Schema.Struct({
  title: Schema.String,
});
const decodeArchiveRow = Schema.decodeUnknownSync(archiveRowSchema);
const decodeArchiveTitle = Schema.decodeUnknownSync(archiveTitleSchema);

function extractSearchToken(text: string, preferCjk = false) {
  const cleaned = text.replace(/\s+/gu, " ").trim();
  if (preferCjk) {
    const match = cleaned.match(/[\u3400-\u9FFF]{2,6}/u);
    if (match) return match[0];
  }
  const ascii = cleaned.match(/[A-Za-z][A-Za-z0-9._-]{2,14}/u);
  if (ascii) return ascii[0];
  return cleaned.slice(0, 4);
}

describe("site search", () => {
  const savedSupabaseUrl = process.env.SUPABASE_URL;
  const savedSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;

  beforeEach(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    searchAiNewsDocumentsMock.mockReset();
  });

  afterEach(() => {
    if (savedSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = savedSupabaseUrl;
    if (savedSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = savedSupabaseKey;
  });

  it("returns empty response for blank query", async () => {
    const result = await Effect.runPromise(searchSiteArchive({ query: "   " }));
    expect(result).toEqual({ items: [], query: "", scope: "all", total: 0 });
  });

  it("searches daily, prompts, design, and douyin scopes with expected hrefs", async () => {
    const [dailyPage, promptsPage, designPage, douyinPage] = await Promise.all([
      Effect.runPromise(getCurationPage(0, 20)),
      Effect.runPromise(getPromptsCurationPage(0, 20)),
      Effect.runPromise(getDesignCurationPage(0, 20)),
      Effect.runPromise(getDouyinCurationPage(0, 20)),
    ]);

    const dailyItem = dailyPage.items[0]!;
    const dailyToken = extractSearchToken(dailyItem.title, true);
    const dailyResult = await Effect.runPromise(searchSiteArchive({ query: dailyToken, scope: "daily", limit: 30 }));
    expect(dailyResult.scope).toBe("daily");
    expect(dailyResult.items.length).toBeGreaterThan(0);
    expect(dailyResult.items.every((item) => item.scope === "daily" && item.href === `/curation/${encodeURIComponent(item.id)}`)).toBe(true);

    const promptItem = promptsPage.items[0]!;
    const promptToken = extractSearchToken(promptItem.title, true);
    const promptResult = await Effect.runPromise(searchSiteArchive({ query: promptToken, scope: "prompts", limit: 30 }));
    expect(promptResult.items.length).toBeGreaterThan(0);
    expect(
      promptResult.items.every(
        (item) =>
          item.scope === "prompts"
          && item.tags.includes(PROMPT_TAG)
          && item.href === `/prompts/${encodeURIComponent(item.id)}`,
      ),
    ).toBe(true);

    const designItem = designPage.items[0]!;
    const designToken = extractSearchToken(designItem.title, true);
    const designResult = await Effect.runPromise(searchSiteArchive({ query: designToken, scope: "design", limit: 30 }));
    expect(designResult.items.length).toBeGreaterThan(0);
    expect(designResult.items.every((item) => item.scope === "design" && item.href === `/design/${encodeURIComponent(item.id)}`)).toBe(true);

    const douyinItem = douyinPage.items[0]!;
    const douyinToken = extractSearchToken(douyinItem.title, true);
    const douyinResult = await Effect.runPromise(searchSiteArchive({ query: douyinToken, scope: "douyin", limit: 30 }));
    expect(douyinResult.items.length).toBeGreaterThan(0);
    expect(
      douyinResult.items.every(
        (item) =>
          item.scope === "douyin"
          && item.meta.startsWith("抖音 · ")
          && item.href === `/curation/${encodeURIComponent(item.id)}`,
      ),
    ).toBe(true);
  });

  it("deduplicates curation ids in scope all", async () => {
    const promptsPage = await Effect.runPromise(getPromptsCurationPage(0, 10));
    const overlapItem = promptsPage.items.find((item) => item.design?.status === "include") ?? promptsPage.items[0]!;
    const result = await Effect.runPromise(searchSiteArchive({ query: overlapItem.title.slice(0, 12), scope: "all", limit: 30 }));
    const matching = result.items.filter((item) => item.id === overlapItem.id);
    expect(matching.length).toBeLessThanOrEqual(1);
    if (matching.length === 1) {
      expect(matching[0]!.scope).toBe("prompts");
      expect(matching[0]!.href).toBe(`/prompts/${encodeURIComponent(overlapItem.id)}`);
    }
  });

  it("searches open-source entries case-insensitively with English query", async () => {
    const entries = await Effect.runPromise(getOpenSourceListEntries());
    const target = entries[0]!;
    const token = extractSearchToken(target.repository, false).toUpperCase();
    const result = await Effect.runPromise(searchSiteArchive({ query: token, scope: "open-source", limit: 20 }));
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.some((item) => item.id === target.slug)).toBe(true);
    expect(result.items.every((item) => item.scope === "open-source" && item.href === `/open-source/${encodeURIComponent(item.id)}`)).toBe(true);
  });

  it("searches local ai-news archive without Supabase env vars and degrades cleanly on RPC failure", async () => {
    const archive = getAiNewsArchive();
    const row = decodeArchiveRow(archive.prepare("SELECT id, content FROM items LIMIT 1").get());
    const content = decodeArchiveTitle(JSON.parse(row.content));
    const token = extractSearchToken(content.title, true);

    const localOnly = await Effect.runPromise(searchSiteArchive({ query: token, scope: "ai-news", limit: 20 }));
    expect(searchAiNewsDocumentsMock).not.toHaveBeenCalled();
    expect(localOnly.items.length).toBeGreaterThan(0);
    expect(localOnly.items.every((item) => item.scope === "ai-news" && item.href === `/ai-news/${encodeURIComponent(item.id)}`)).toBe(true);

    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
    searchAiNewsDocumentsMock.mockReturnValue(Effect.fail(new Error("rpc unavailable")));

    const degraded = await Effect.runPromise(searchSiteArchive({ query: token, scope: "ai-news", limit: 20 }));
    expect(searchAiNewsDocumentsMock).toHaveBeenCalledWith(token.toLocaleLowerCase("en-US"), 20);
    expect(degraded.items).toEqual(localOnly.items);

    const target = localOnly.items[0]!;
    searchAiNewsDocumentsMock.mockReturnValue(
      Effect.succeed([
        {
          content: "Supabase 增量更新摘要",
          id: `ai-news:${target.id}`,
          publishedAt: "2026-12-19T00:00:00.000Z",
          score: 99,
          sourceId: target.id,
          sourceUrl: `/ai-news/${encodeURIComponent(target.id)}`,
          title: `${target.title}（实时更新）`,
        },
      ]),
    );
    const merged = await Effect.runPromise(searchSiteArchive({ query: token, scope: "ai-news", limit: 20 }));
    expect(merged.items[0]?.id).toBe(target.id);
    expect(merged.items[0]?.title).toBe(`${target.title}（实时更新）`);
    expect(merged.items[0]?.meta).toBe(target.meta);
  });

  it("matches Chinese multi-term queries across scopes in scope all", async () => {
    const result = await Effect.runPromise(searchSiteArchive({ query: "提示词 写作", scope: "all", limit: 20 }));
    expect(result.items.length).toBeGreaterThan(0);
    const keys = new Set(result.items.map((item) => `${item.scope}:${item.id}`));
    expect(keys.size).toBe(result.items.length);
  });

  it("generates centered ~120-char snippets around deep matches", async () => {
    const dailyPage = await Effect.runPromise(getCurationPage(0, 50));
    const longItem = dailyPage.items.find((item) => item.text.length > 220 && !item.summary.includes(item.text.slice(140, 146)));
    expect(longItem).toBeDefined();
    const needle = longItem!.text.slice(140, 152).replace(/\s+/gu, " ").trim();
    const result = await Effect.runPromise(searchSiteArchive({ query: needle, scope: "daily", limit: 30 }));
    const hit = result.items.find((item) => item.id === longItem!.id);
    expect(hit).toBeDefined();
    expect(hit!.snippet.length).toBeLessThanOrEqual(124);
    expect(hit!.snippet.toLocaleLowerCase("en-US")).toContain(needle.toLocaleLowerCase("en-US"));
    expect(hit!.snippet.startsWith("…")).toBe(true);
  });
});

describe("GET /api/search", () => {
  beforeEach(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    searchAiNewsDocumentsMock.mockReset();
  });

  it("returns cached JSON with ETag and supports 304", async () => {
    const response = await GET({
      request: new Request("http://localhost/api/search?q=ai&scope=open-source&limit=5"),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=30, s-maxage=300, stale-while-revalidate=600");
    const etag = response.headers.get("etag");
    expect(etag).toBeTruthy();
    const payload = await response.json();
    expect(payload.scope).toBe("open-source");
    expect(payload.query).toBe("ai");
    expect(Array.isArray(payload.items)).toBe(true);
    expect(payload.items.length).toBeLessThanOrEqual(5);

    const notModified = await GET({
      request: new Request("http://localhost/api/search?q=ai&scope=open-source&limit=5", {
        headers: { "if-none-match": etag! },
      }),
    });
    expect(notModified.status).toBe(304);
  });

  it("rejects missing, invalid, unknown, and duplicate query params with cached 400", async () => {
    const badUrls = [
      "http://localhost/api/search",
      "http://localhost/api/search?q=",
      "http://localhost/api/search?q=%20%20",
      `http://localhost/api/search?q=${"a".repeat(101)}`,
      "http://localhost/api/search?q=ai&scope=invalid",
      "http://localhost/api/search?q=ai&limit=0",
      "http://localhost/api/search?q=ai&limit=31",
      "http://localhost/api/search?q=ai&limit=-1",
      "http://localhost/api/search?q=ai&limit=01",
      "http://localhost/api/search?q=ai&limit=1.5",
      "http://localhost/api/search?q=ai&limit=abc",
      "http://localhost/api/search?q=ai&unknown=1",
      "http://localhost/api/search?q=ai&q=llm",
      "http://localhost/api/search?q=ai&scope=all&scope=daily",
      "http://localhost/api/search?q=ai&limit=5&limit=10",
    ];

    for (const url of badUrls) {
      const response = await GET({ request: new Request(url) });
      expect(response.status, url).toBe(400);
      expect(response.headers.get("cache-control"), url).toBe("public, s-maxage=60");
    }
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { mockPlatform } from "./platform-fixture";
import { sections, createFeed } from "../src/lib/content";
import { SEARCH_SCOPES, searchSite } from "../src/lib/search";
import { curation } from "./content-fixtures";

let platform: ReturnType<typeof mockPlatform>;
beforeEach(() => { platform = mockPlatform(); });

describe("prompts section", () => {
  test("appears between curation and design and fetches /api/prompts", async () => {
    expect(sections.map((section) => section.id)).toEqual([
      "ai-news",
      "curation",
      "prompts",
      "design",
      "douyin",
      "open-source",
    ]);
    expect(sections[2]?.label).toBe("提示词");
    const feed = createFeed("prompts", () => {});
    const load = Effect.runPromise(feed.load());
    expect(platform.latest().options.url).toContain("/api/prompts?offset=0&limit=20");
    platform.latest().success({ items: [curation("prompt-1")], hasMore: false });
    await load;
    expect(feed.state.items[0]?.id).toBe("prompt-1");
    expect(feed.state.loaded).toBe(true);
  });
});

describe("searchSite", () => {
  test("matches Web search scopes and decodes hits from /api/search", async () => {
    expect(SEARCH_SCOPES.map((scope) => scope.id)).toEqual([
      "all",
      "ai-news",
      "daily",
      "prompts",
      "design",
      "douyin",
      "open-source",
    ]);
    const query = Effect.runPromise(searchSite("  Agent 工作流  ", "prompts"));
    expect(platform.latest().options.url).toContain(
      `/api/search?q=${encodeURIComponent("Agent 工作流")}&scope=prompts&limit=18`,
    );
    platform.latest().success({
      query: "Agent 工作流",
      scope: "prompts",
      total: 1,
      items: [{
        id: "p-1",
        scope: "prompts",
        title: "Agent 提示词",
        snippet: "工作流片段",
        href: "/prompts/p-1",
        publishedAt: "2026-10-18T00:00:00Z",
        tags: ["提示词"],
        meta: "X · @author",
      }],
    });
    const result = await query;
    expect(result.total).toBe(1);
    expect(result.items[0]?.scope).toBe("prompts");
  });

  test("returns empty results for blank queries without sending a request", async () => {
    const result = await Effect.runPromise(searchSite("   ", "all"));
    expect(result).toEqual({ query: "", scope: "all", total: 0, items: [] });
    expect(platform.requests).toHaveLength(0);
  });

  test("supports request cancellation via registerCancel", async () => {
    let cancel: (() => void) | undefined;
    const promise = Effect.runPromiseExit(searchSite("design", "all", (fn) => { cancel = fn; }));
    expect(platform.requests).toHaveLength(1);
    cancel?.();
    const exit = await promise;
    expect(platform.latest().aborted).toBe(true);
    expect(exit._tag).toBe("Failure");
  });

  test("rejects oversized queries and malformed server responses", async () => {
    const tooLong = await Effect.runPromise(searchSite("a".repeat(101), "all").pipe(Effect.flip));
    expect(tooLong._tag).toBe("OperationError");
    expect(platform.requests).toHaveLength(0);

    const invalid = Effect.runPromise(searchSite("test", "all").pipe(Effect.flip));
    platform.latest().success({ query: "test", scope: "unknown-scope", total: 0, items: [] });
    const error = await invalid;
    expect(error._tag).toBe("SchemaError");
  });
});

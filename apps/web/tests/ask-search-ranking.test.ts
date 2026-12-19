import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { searchAiNewsDocuments } from "@/lib/ai-news";
import { searchAskDocuments } from "@/lib/ask-search.server";
import { searchLocalAskDocuments } from "@/lib/curation-search.server";

vi.mock("@/lib/ai-news", () => ({ searchAiNewsDocuments: vi.fn() }));
vi.mock("@/lib/curation-search.server", () => ({ searchLocalAskDocuments: vi.fn() }));

const document = (id: string, score = 1) => ({
  content: id,
  id,
  publishedAt: null,
  score,
  scope: "daily" as const,
  section: null,
  sourceId: id,
  sourceUrl: `/curation/${id}`,
  title: id,
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe("searchAskDocuments ranking", () => {
  it("rewards documents found by both exact and fallback retrieval", async () => {
    vi.mocked(searchLocalAskDocuments).mockImplementation((query) => {
      if (query === "alpha beta") return [document("exact"), document("shared")];
      if (query === "alpha") return [document("shared"), document("fallback")];
      return [];
    });

    const results = await Effect.runPromise(searchAskDocuments("alpha beta", "daily"));
    expect(results.map(({ id }) => id)).toEqual(["shared", "exact", "fallback"]);
  });

  it("normalizes incompatible source scores by rank", async () => {
    vi.mocked(searchLocalAskDocuments).mockImplementation((_query, scope) =>
      scope === "daily" ? [document("localFirst", 1), document("localSecond", 1)] : [],
    );
    vi.mocked(searchAiNewsDocuments).mockReturnValue(
      Effect.succeed([document("remoteFirst", 1_000), document("remoteSecond", 999)]),
    );

    const results = await Effect.runPromise(searchAskDocuments("?", "all"));
    expect(results.map(({ id }) => id)).toEqual(["remoteFirst", "localFirst", "remoteSecond", "localSecond"]);
  });

  it("skips fallback queries once exact retrieval already reaches the limit", async () => {
    vi.mocked(searchLocalAskDocuments).mockImplementation((query) =>
      query === "alpha beta gamma delta"
        ? Array.from({ length: 6 }, (_, index) => document(`exact-${index}`))
        : [document("unexpected-fallback")],
    );

    const results = await Effect.runPromise(searchAskDocuments("alpha beta gamma delta", "daily"));
    expect(results).toHaveLength(6);
    expect(searchLocalAskDocuments).toHaveBeenCalledTimes(1);
    expect(searchLocalAskDocuments).toHaveBeenCalledWith("alpha beta gamma delta", "daily");
  });

  it("stops fallback retrieval early once enough distinct documents are found", async () => {
    vi.mocked(searchLocalAskDocuments).mockImplementation((query) => {
      if (query === "alpha beta gamma delta") return [document("exact-1"), document("exact-2")];
      if (query === "alpha") return [document("fb-1"), document("fb-2"), document("fb-3"), document("fb-4")];
      return [document(`later-${query}`)];
    });

    const results = await Effect.runPromise(searchAskDocuments("alpha beta gamma delta", "daily"));
    expect(results).toHaveLength(6);
    expect(searchLocalAskDocuments).toHaveBeenCalledTimes(2);
    expect(searchLocalAskDocuments).toHaveBeenNthCalledWith(1, "alpha beta gamma delta", "daily");
    expect(searchLocalAskDocuments).toHaveBeenNthCalledWith(2, "alpha", "daily");
  });

  it("runs zero-exact-match fallback terms concurrently and fuses deterministically", async () => {
    vi.mocked(searchLocalAskDocuments).mockReturnValue([]);
    let active = 0;
    let maxActive = 0;
    vi.mocked(searchAiNewsDocuments).mockImplementation((query) =>
      Effect.gen(function* () {
        if (query === "alpha beta") return [];
        active += 1;
        maxActive = Math.max(maxActive, active);
        yield* Effect.sleep("20 millis");
        active -= 1;
        if (query === "alpha") return [document("shared"), document("only-alpha")];
        if (query === "beta") return [document("shared"), document("only-beta")];
        return [];
      }),
    );

    const results = await Effect.runPromise(searchAskDocuments("alpha beta", "ai-news"));
    expect(maxActive).toBe(2);
    expect(results.map(({ id }) => id)).toEqual(["shared", "only-alpha", "only-beta"]);
  });
});

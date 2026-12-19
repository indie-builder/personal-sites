import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server-only", () => ({}));

const { getCurationPage, getDesignCurationPage, getPromptsCurationPage } = await import("../src/lib/curation");
const { getOpenSourceListEntries } = await import("../src/lib/open-source");
const { findRelatedClippingsForCuration, findRelatedClippingsForOpenSource } =
  await import("../src/lib/related-clippings.server");

const VALID_SECTION_LABELS = new Set(["每日关注", "提示词", "设计收藏", "抖音收藏", "开源关注"]);

function isValidHref(href: string, sectionLabel: string) {
  if (sectionLabel === "提示词") return href.startsWith("/prompts/");
  if (sectionLabel === "设计收藏") return href.startsWith("/design/");
  if (sectionLabel === "开源关注") return href.startsWith("/open-source/");
  return href.startsWith("/curation/");
}

describe("related clippings", () => {
  it("returns bounded related clippings for a real X curation item excluding self", async () => {
    const page = await Effect.runPromise(getCurationPage(0, 10));
    const target = page.items[0]!;
    const related = await Effect.runPromise(findRelatedClippingsForCuration(target.id, 3));

    expect(related.length).toBeGreaterThan(0);
    expect(related.length).toBeLessThanOrEqual(3);
    expect(related.every((item) => item.id !== target.id)).toBe(true);
    expect(new Set(related.map((item) => item.href)).size).toBe(related.length);

    for (const item of related) {
      expect(item.title.length).toBeGreaterThan(0);
      expect(VALID_SECTION_LABELS.has(item.sectionLabel)).toBe(true);
      expect(isValidHref(item.href, item.sectionLabel)).toBe(true);
      expect(item.date.length).toBeGreaterThan(0);
      expect(item.reason.length).toBeGreaterThan(0);
    }
  });

  it("maps prompt and design curation items to their dedicated routes", async () => {
    const [promptsPage, designPage] = await Promise.all([
      Effect.runPromise(getPromptsCurationPage(0, 5)),
      Effect.runPromise(getDesignCurationPage(0, 5)),
    ]);

    const promptRelated = await Effect.runPromise(findRelatedClippingsForCuration(promptsPage.items[0]!.id, 5));
    expect(promptRelated.length).toBeGreaterThan(0);
    for (const item of promptRelated) {
      expect(isValidHref(item.href, item.sectionLabel)).toBe(true);
    }

    const designRelated = await Effect.runPromise(findRelatedClippingsForCuration(designPage.items[0]!.id, 5));
    expect(designRelated.length).toBeGreaterThan(0);
    for (const item of designRelated) {
      expect(isValidHref(item.href, item.sectionLabel)).toBe(true);
    }
  });

  it("returns related clippings for a real open-source item", async () => {
    const entries = await Effect.runPromise(getOpenSourceListEntries());
    const target = entries.find((entry) => entry.slug === "herdr") ?? entries[0]!;
    const related = await Effect.runPromise(findRelatedClippingsForOpenSource(target.slug, 3));

    expect(related.length).toBeGreaterThan(0);
    expect(related.length).toBeLessThanOrEqual(3);
    expect(related.every((item) => item.id !== target.slug)).toBe(true);

    for (const item of related) {
      expect(VALID_SECTION_LABELS.has(item.sectionLabel)).toBe(true);
      expect(isValidHref(item.href, item.sectionLabel)).toBe(true);
      expect(item.date.length).toBeGreaterThan(0);
      expect(item.reason.length).toBeGreaterThan(0);
    }
    expect(related.some((item) => item.sectionLabel !== "开源关注")).toBe(true);
  });

  it("returns [] for unknown ids, unknown slugs, and non-positive limits", async () => {
    expect(await Effect.runPromise(findRelatedClippingsForCuration("missing-id"))).toEqual([]);
    expect(await Effect.runPromise(findRelatedClippingsForOpenSource("missing-slug"))).toEqual([]);

    const page = await Effect.runPromise(getCurationPage(0, 1));
    expect(await Effect.runPromise(findRelatedClippingsForCuration(page.items[0]!.id, 0))).toEqual([]);
    expect(await Effect.runPromise(findRelatedClippingsForCuration(page.items[0]!.id, -2))).toEqual([]);
  });

  it("ranks deterministically, promotes cross-section diversity, and stays fast when warm", async () => {
    const page = await Effect.runPromise(getCurationPage(0, 20));
    const target = page.items[0]!;

    const first = await Effect.runPromise(findRelatedClippingsForCuration(target.id, 3));
    const start = performance.now();
    const second = await Effect.runPromise(findRelatedClippingsForCuration(target.id, 3));
    const elapsedMs = performance.now() - start;

    expect(second).toEqual(first);
    expect(elapsedMs).toBeLessThan(50);

    const diverseSample = await Promise.all(
      page.items.slice(0, 10).map((item) => Effect.runPromise(findRelatedClippingsForCuration(item.id, 3))),
    );
    expect(diverseSample.some((results) => new Set(results.map((item) => item.sectionLabel)).size >= 2)).toBe(true);
  });
});

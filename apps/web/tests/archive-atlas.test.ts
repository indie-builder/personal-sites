import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server-only", () => ({}));

const { getArchiveAtlas, resetArchiveAtlasCacheForTests } = await import("../src/lib/archive-atlas.server");
const { MONTH_PARAM_PATTERN } = await import("../src/lib/archive-atlas-types");
const { Route } = await import("../src/routes/api/atlas");

const GET = (Route.options.server!.handlers as { GET: (ctx: { request: Request }) => Response | Promise<Response> }).GET;

describe("archive atlas aggregation", () => {
  it("computes consistent totals, ascending months, topTags, and matrix from local sqlite snapshots", async () => {
    resetArchiveAtlasCacheForTests();
    const data = await Effect.runPromise(getArchiveAtlas());

    expect(data.totals.all).toBe(
      data.totals.curation + data.totals.douyin + data.totals.aiNews + data.totals.openSource,
    );
    expect(data.totals.all).toBeGreaterThan(0);
    expect(data.totals.curation).toBeGreaterThan(0);
    expect(data.totals.douyin).toBeGreaterThan(0);
    expect(data.totals.aiNews).toBeGreaterThan(0);
    expect(data.totals.openSource).toBeGreaterThan(0);
    expect(data.totals.design).toBeGreaterThanOrEqual(0);
    expect(data.totals.design).toBeLessThanOrEqual(data.totals.curation);
    expect(data.totals.prompts).toBeGreaterThanOrEqual(0);
    expect(data.totals.prompts).toBeLessThanOrEqual(data.totals.curation);

    expect(data.months.length).toBeGreaterThan(0);
    expect(data.range.from).toBe(data.months[0]!.month);
    expect(data.range.to).toBe(data.months.at(-1)!.month);

    let sumCuration = 0;
    let sumDouyin = 0;
    let sumAiNews = 0;
    let sumDesign = 0;
    let sumPrompts = 0;

    for (let index = 0; index < data.months.length; index += 1) {
      const entry = data.months[index]!;
      expect(MONTH_PARAM_PATTERN.test(entry.month)).toBe(true);
      if (index > 0) {
        expect(entry.month > data.months[index - 1]!.month).toBe(true);
      }
      expect(entry.curation).toBeGreaterThanOrEqual(0);
      expect(entry.douyin).toBeGreaterThanOrEqual(0);
      expect(entry.design).toBeGreaterThanOrEqual(0);
      expect(entry.design).toBeLessThanOrEqual(entry.curation);
      expect(entry.prompts).toBeGreaterThanOrEqual(0);
      expect(entry.prompts).toBeLessThanOrEqual(entry.curation);
      expect(entry.aiNews).toBeGreaterThanOrEqual(0);
      expect(entry.total).toBe(entry.curation + entry.douyin + entry.aiNews);
      for (let tagIndex = 1; tagIndex < entry.topTags.length; tagIndex += 1) {
        expect(entry.topTags[tagIndex - 1]!.count).toBeGreaterThanOrEqual(entry.topTags[tagIndex]!.count);
      }
      sumCuration += entry.curation;
      sumDouyin += entry.douyin;
      sumAiNews += entry.aiNews;
      sumDesign += entry.design;
      sumPrompts += entry.prompts;
    }

    expect(sumCuration).toBe(data.totals.curation);
    expect(sumDouyin).toBe(data.totals.douyin);
    expect(sumAiNews).toBe(data.totals.aiNews);
    expect(sumDesign).toBe(data.totals.design);
    expect(sumPrompts).toBe(data.totals.prompts);

    expect(data.topTags.length).toBeGreaterThan(0);
    expect(data.topTags.length).toBeLessThanOrEqual(8);
    expect(Object.keys(data.matrix)).toEqual(data.topTags);

    for (const tag of data.topTags) {
      const row = data.matrix[tag]!;
      let tagSum = 0;
      for (const entry of data.months) {
        const count = row[entry.month];
        expect(count).toBeGreaterThanOrEqual(0);
        tagSum += count!;
        const monthTag = entry.topTags.find((item) => item.tag === tag);
        if (monthTag) {
          expect(count).toBe(monthTag.count);
        }
      }
      expect(tagSum).toBeGreaterThan(0);
    }

    const cached = await Effect.runPromise(getArchiveAtlas());
    expect(cached).toBe(data);
  });
});

describe("GET /api/atlas", () => {
  it("returns cached JSON with ETag and supports 304", async () => {
    const response = await GET({
      request: new Request("http://localhost/api/atlas"),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=60, s-maxage=300, stale-while-revalidate=86400",
    );
    const etag = response.headers.get("etag");
    expect(etag).toBeTruthy();

    const payload = await response.json();
    expect(payload.totals.all).toBe(
      payload.totals.curation + payload.totals.douyin + payload.totals.aiNews + payload.totals.openSource,
    );
    expect(Array.isArray(payload.months)).toBe(true);
    expect(Array.isArray(payload.topTags)).toBe(true);

    const notModified = await GET({
      request: new Request("http://localhost/api/atlas", {
        headers: { "if-none-match": etag! },
      }),
    });
    expect(notModified.status).toBe(304);
  });

  it("rejects any query parameters with cached 400", async () => {
    const badUrls = [
      "http://localhost/api/atlas?foo=bar",
      "http://localhost/api/atlas?month=2026-10",
      "http://localhost/api/atlas?refresh=1",
      "http://localhost/api/atlas?tag=",
    ];
    for (const url of badUrls) {
      const response = await GET({ request: new Request(url) });
      expect(response.status, url).toBe(400);
      expect(response.headers.get("cache-control"), url).toBe("public, s-maxage=60");
    }
  });
});

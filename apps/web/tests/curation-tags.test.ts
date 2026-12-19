import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server-only", () => ({}));
const { getCurationPage, getCurationTags } = await import("../src/lib/curation");
const { Route } = await import("../src/routes/api/curation");
// vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
const GET = (Route.options.server!.handlers as { GET: (ctx: { request: Request }) => Response | Promise<Response> }).GET;

describe("curation topic filters", () => {
  it("counts the full X corpus and paginates within a tag", async () => {
    const tags = await Effect.runPromise(getCurationTags());
    expect(tags[0].tag).toBe("提示词");
    expect(tags.slice(0, 9).map(({ tag }) => tag)).toEqual([
      "提示词",
      "视频提示词",
      "软件工程提示词",
      "图像提示词",
      "写作提示词",
      "学习提示词",
      "研究提示词",
      "助手提示词",
      "技能",
    ]);
    // 取父类、两个子类、非提示词类各一作代表，验证全库计数与分页。
    const representative = new Set(["提示词", "视频提示词", "助手提示词", "技能"]);
    for (const { tag, count, headId } of tags.filter(({ tag }) => representative.has(tag))) {
      const full = await Effect.runPromise(getCurationPage(0, 10_000, tag));
      expect(full.items).toHaveLength(count);
      expect(full.items[0].id).toBe(headId);
      expect(count).toBeGreaterThan(0);
      expect(full.items.every((item) => item.source.platform === "x" && item.tags.includes(tag))).toBe(true);
      if (tag !== "提示词" && tag.endsWith("提示词")) {
        expect(full.items.every((item) => item.tags.includes("提示词"))).toBe(true);
      }
      const first = await Effect.runPromise(getCurationPage(0, 20, tag));
      const second = await Effect.runPromise(getCurationPage(20, 20, tag));
      expect(first.hasMore).toBe(count > 20);
      expect([...first.items, ...second.items]).toEqual(full.items.slice(0, 40));
    }
  });

  it("classifies prompts by purpose rather than the coding tool or attachment", async () => {
    const parent = await Effect.runPromise(getCurationPage(0, 10_000, "提示词"));
    // 自由用途标签不要求固定后缀；总类条目仍须有具体主题，证据不足可仅保留总类。
    expect(parent.items.every((item) => item.tags.includes("提示词") && item.tags.length <= 8)).toBe(true);
    const animation = parent.items.find((item) => item.id === "2104846047256469948")!;
    expect(animation.tags).toContain("视频提示词");
    expect(animation.tags).not.toContain("软件工程提示词");
    expect(parent.items.find((item) => item.id === "2098003579449794570")!.tags).toContain("图像提示词");
    expect(parent.items.find((item) => item.id === "2075959048432984123")!.tags).toContain("学习提示词");
    expect(parent.items.find((item) => item.id === "2093838678565286324")!.tags).toContain("助手提示词");
  });

  it("filters the API before pagination and retains public cache headers", async () => {
    const response = await GET({ request: new Request("http://localhost/api/curation?tag=%E6%8F%90%E7%A4%BA%E8%AF%8D&offset=20") });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("s-maxage=31536000");
    expect(await response.json()).toEqual(await Effect.runPromise(getCurationPage(20, 20, "提示词")));
    const unfiltered = await GET({ request: new Request("http://localhost/api/curation") });
    expect(await unfiltered.json()).toEqual(await Effect.runPromise(getCurationPage()));
  });

  it("handles unknown tags as empty and validates untrusted input", async () => {
    expect(await Effect.runPromise(getCurationPage(0, 20, "' OR 1=1 --"))).toEqual({ hasMore: false, items: [] });
    await expect(Effect.runPromise(getCurationPage(0, -2))).rejects.toThrow("分页参数无效。");
    await expect(Effect.runPromise(getCurationPage(-1, 20))).rejects.toThrow("分页参数无效。");
    for (const query of [
      "tag=",
      `tag=${"a".repeat(41)}`,
      "tag=nonexistent-random-tag",
      "tag=%E6%8F%90%E7%A4%BA%E8%AF%8D&cb=1",
      "offset=-1",
      "offset=7",
      "tag=%E6%8F%90%E7%A4%BA%E8%AF%8D&limit=51",
    ]) {
      const response = await GET({ request: new Request(`http://localhost/api/curation?${query}`) });
      expect(response.status, query).toBe(400);
      expect(response.headers.get("cache-control"), query).toBe("public, s-maxage=60");
    }
  });
});

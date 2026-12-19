import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import * as runtime from "../src/lib/runtime";

type PageInstance = WechatMiniprogram.Page.TrivialInstance;
type Pending = {
  url: string;
  aborted: boolean;
  success: (response: { statusCode: number; data: unknown }) => void;
  fail: (error: { errMsg: string }) => void;
};

async function bundlePage(relativePath: string) {
  const build = await Bun.build({
    entrypoints: [new URL(relativePath, import.meta.url).pathname],
    target: "browser",
    format: "cjs",
    external: ["*/lib/runtime"],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  return build.outputs[0]!.text();
}

const [homeCode, detailCode] = await Promise.all([
  bundlePage("../src/pages/home/index.ts"),
  bundlePage("../src/pages/detail/index.ts"),
]);

let originalWx: PropertyDescriptor | undefined;
let wxMock: Record<string, unknown>;
let requests: Pending[];
let navigated: string[];
let copied: string[];
let emittedCitations: unknown[];
let mounted: PageInstance[];

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const tap = (dataset: Record<string, unknown>) => ({ currentTarget: { dataset } });
const news = (id: string) => ({ id, title: `新闻 ${id}`, summary: "公开摘要", category: "ai-models", sourceName: "公开来源", publishedAt: "2026-10-18", selected: false });
const promptBase = (id: string) => ({
  id,
  title: "策展标题",
  summary: "导读",
  text: "You are a helpful editor.",
  author: { handle: "public", name: "公开作者" },
  source: { platform: "x", label: "X", url: "https://x.com/public/status/1" },
  publishedAt: "2026-10-18",
  collectedAt: null,
  tags: ["提示词"],
  attachments: ["图片", "视频"],
  media: [
    { url: "https://example.com/image.jpg", previewUrl: "https://example.com/preview.jpg", videoUrl: null, width: 800, height: 600 },
    { url: "https://example.com/poster.jpg", previewUrl: "https://example.com/poster.jpg", videoUrl: "https://video.twimg.com/ext_tw_video/123/pu/vid/a.mp4", width: 720, height: 1280 },
  ],
  prompt: { translation: "你是一名有帮助的编辑。", quoteTranslation: "引用译文" },
});

function mount(code: string): PageInstance {
  let definition: PageInstance | undefined;
  runInNewContext(code, {
    require: () => runtime,
    Page: (options: PageInstance) => { definition = options; },
    wx: wxMock,
  });
  if (!definition) throw new Error("Missing registered Page");
  const page: PageInstance = {
    ...definition,
    data: structuredClone(definition.data),
    setData(update: Record<string, unknown>, callback?: () => void) {
      for (const [path, value] of Object.entries(update)) {
        const keys = path.replace(/\[(\d+)\]/g, ".$1").split(".");
        let target = this.data;
        for (const key of keys.slice(0, -1)) target = target[key];
        target[keys[keys.length - 1]!] = value;
      }
      callback?.();
    },
  };
  for (const [key, value] of Object.entries(page)) if (typeof value === "function") page[key] = value.bind(page);
  mounted.push(page);
  return page;
}

function respond(index: number, data: unknown, statusCode = 200) {
  const request = requests[index];
  if (!request) throw new Error(`Missing request ${index}`);
  request.success({ statusCode, data });
}

beforeEach(() => {
  requests = []; navigated = []; copied = []; emittedCitations = []; mounted = [];
  originalWx = Object.getOwnPropertyDescriptor(globalThis, "wx");
  wxMock = {
    request(options: Omit<Pending, "aborted">) {
      const request = { ...options, aborted: false };
      requests.push(request);
      return { abort() { request.aborted = true; request.fail({ errMsg: "request:fail abort" }); } };
    },
    navigateTo(options: { url: string; success?: (result: { eventChannel: { emit: (event: string, data: unknown) => void } }) => void }) {
      navigated.push(options.url);
      options.success?.({ eventChannel: { emit(_event: string, data: unknown) { emittedCitations.push(data); } } });
    },
    stopPullDownRefresh() {},
    setNavigationBarTitle() {},
    showToast() {},
    setClipboardData(options: { data: string; success: () => void }) { copied.push(options.data); options.success(); },
    createVideoContext() { return { pause() {} }; },
    pageScrollTo(options: { complete: () => void }) { options.complete(); },
    getWindowInfo() { return { windowWidth: 390 }; },
  };
  Object.defineProperty(globalThis, "wx", { configurable: true, value: wxMock });
});

afterEach(() => {
  mounted.forEach((page) => page.onUnload?.());
  if (originalWx) Object.defineProperty(globalThis, "wx", originalWx);
  else Reflect.deleteProperty(globalThis, "wx");
});

describe("prompts search, citation, and detail lifecycle", () => {
  test("toggleable search requests /api/search, opens hits safely, cancels stale queries and cleans up on unload", async () => {
    const home = mount(homeCode);
    home.onLoad?.({});
    respond(0, { items: [news("n1")], hasMore: false });
    await settle();

    home.toggleSearch();
    expect(home.data.searchOpen).toBe(true);
    home.onSearchInput({ detail: { value: "提示词" } });
    home.submitSearch();
    expect(requests[1]?.url).toContain("/api/search?q=%E6%8F%90%E7%A4%BA%E8%AF%8D&scope=all&limit=18");
    home.selectSearchScopeIndex({ detail: { value: "3" } });
    expect(home.data.searchScope).toBe("prompts");
    expect(requests[1]?.aborted).toBe(true);
    expect(requests[2]?.url).toContain("/api/search?q=%E6%8F%90%E7%A4%BA%E8%AF%8D&scope=prompts&limit=18");
    respond(2, {
      query: "提示词",
      scope: "prompts",
      total: 2,
      items: [
        { id: "p1", scope: "prompts", title: "提示词标题", snippet: "提示词片段", href: "/prompts/p1", publishedAt: "2026-10-18T00:00:00Z", tags: ["提示词"], meta: "X · @author" },
        { id: "n1", scope: "ai-news", title: "动态标题", snippet: "摘要", href: "/ai-news/n1", publishedAt: "2026-10-18T00:00:00Z", tags: ["模型"], meta: "来源" },
      ],
    });
    await settle();
    expect(home.data.searchTotal).toBe(2);
    expect(home.data.searchResults[0].section).toBe("prompts");
    expect(home.data.searchResults[0].scopeLabel).toBe("提示词");
    home.openSearchHit(tap({ index: 0 }));
    expect(navigated[0]).toBe("/pages/detail/index?citation=1");
    expect(emittedCitations[0]).toMatchObject({
      title: "提示词标题",
      content: "提示词片段",
      section: "prompts",
      scope: "prompts",
    });
    home.openSearchHit(tap({ index: 1 }));
    expect(navigated[1]).toBe("/pages/detail/index?section=ai-news&id=n1");

    home.submitSearch();
    home.onUnload?.();
    expect(requests[3]?.aborted).toBe(true);
  });

  test("citation EventChannel renders safe readable text, rejects malformed payloads and cleans its listener", () => {
    const detail = mount(detailCode);
    let listener: ((source: unknown) => void) | undefined;
    let removed = false;
    detail.getOpenerEventChannel = () => ({
      emit() {},
      once() {},
      on(name: string, callback: (source: unknown) => void) { expect(name).toBe("citation"); listener = callback; },
      off(name: string, callback: (source: unknown) => void) { removed = name === "citation" && callback === listener; },
    });
    detail.onLoad?.({ citation: "1" });
    expect(detail.data.error).toContain("引用资料未能读取");
    listener?.({ title: "来源", content: 1, sourceUrl: "https://example.com", scope: "profile" });
    expect(detail.data.error).toContain("格式异常");
    listener?.({ title: "来源", content: "# 引用\n\n<script>不执行</script>", sourceUrl: "javascript:alert(1)", scope: "profile" });
    expect(detail.data.error).toBe("");
    expect(detail.data.meta).toBe("个人资料");
    expect(detail.data.sourceUrl).toBe("");
    expect(JSON.stringify(detail.data.nodes)).toContain("<script>不执行</script>");
    expect(requests).toHaveLength(0);
    detail.onUnload?.();
    expect(removed).toBe(true);
    listener?.({ title: "迟到", content: "", sourceUrl: "", scope: "profile" });
    expect(detail.data.title).toBe("来源");
  });

  test("prompts detail shows optional translations and copies prompt text", async () => {
    const raw = promptBase("prompt-1");
    runtime.stashRow("prompts", { id: raw.id, title: raw.title, summary: raw.summary, date: "2026-10-18", meta: "@public", thumbnail: "", raw });
    const detail = mount(detailCode);
    detail.onLoad?.({ section: "prompts", id: raw.id });
    await settle();
    expect(detail.data.isPrompt).toBe(true);
    expect(detail.data.translation).toBe("你是一名有帮助的编辑。");
    expect(detail.data.quoteTranslation).toBe("引用译文");
    detail.copyPrompt();
    expect(copied[0]).toBe("You are a helpful editor.");
    detail.copyMarkdown();
    expect(copied[1]).toContain("## 中文译文\n\n你是一名有帮助的编辑。");
    expect(copied[1]).toContain("> 引用译文");
  });
});

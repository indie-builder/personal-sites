import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subscribeAskLaunch, type AskLaunchPayload } from "@/components/ask-bridge";
import { KeyboardNavigation } from "@/components/keyboard-navigation";
import { MediaLightbox, openMediaLightbox } from "@/components/media-lightbox";
import { OpenSourceRepositoryBrowser } from "@/components/open-source-repository-browser";
import { ProfileReadingMode } from "@/components/profile-reading-mode";
import { PromptWorkbench } from "@/components/prompt-workbench";
import { ReadingShelfDrawer, openReadingShelf } from "@/components/reading-shelf-drawer";
import {
  clearSavedItems,
  formatShelfAsMarkdown,
  markItemRead,
  toggleSavedItem,
  useIsItemRead,
  type SavedReadingItem,
} from "@/components/reading-state";
import { SiteSearchPalette, openSiteSearch } from "@/components/site-search-palette";

const routerState = {
  navigate: vi.fn(),
  pathname: "/ai-news",
};

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => routerState.navigate,
  useLocation: (options?: { select?: (location: { pathname: string }) => unknown }) => {
    const location = { pathname: routerState.pathname };
    return options?.select ? options.select(location) : location;
  },
}));

const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function stubMatchMedia(matches = false) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function stubClipboard(writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  routerState.navigate.mockReset();
  routerState.pathname = "/ai-news";
  stubMatchMedia(false);
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  clearSavedItems();
  localStorage.clear();
  sessionStorage.clear();
  for (const key of Object.keys(document.body.dataset)) {
    delete document.body.dataset[key];
  }
  vi.unstubAllGlobals();
  if (originalScrollIntoView) {
    Object.defineProperty(Element.prototype, "scrollIntoView", originalScrollIntoView);
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
  if (originalClipboard) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
  window.history.replaceState(null, "", "/");
});

describe("SiteSearchPalette", () => {
  it("renders highlighted /api/search hits and hands the query off to ask", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        query: "Effect",
        scope: "all",
        total: 1,
        items: [
          {
            id: "hit-1",
            scope: "ai-news",
            title: "Effect Schema 实践",
            snippet: "用 Effect 校验客户端响应",
            href: "/ai-news/effect-schema",
            publishedAt: "2026-12-19T00:00:00.000Z",
            tags: ["Effect"],
            meta: "AI 新闻",
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const launches: AskLaunchPayload[] = [];
    const unsubscribe = subscribeAskLaunch((payload) => launches.push(payload));
    try {
      render(<SiteSearchPalette />);
      act(() => {
        openSiteSearch();
      });

      const input = screen.getByRole("combobox", { name: "搜索全站内容" });
      fireEvent.change(input, { target: { value: "Effect" } });

      const option = await screen.findByRole("option", { name: /Effect Schema 实践/u });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const requestUrl = String(fetchMock.mock.calls[0]?.[0]);
      expect(requestUrl).toContain("/api/search?");
      expect(requestUrl).toContain("q=Effect");

      const marks = Array.from(option.querySelectorAll("mark")).map((node) => node.textContent);
      expect(marks).toContain("Effect");
      expect(marks.length).toBeGreaterThanOrEqual(2);

      fireEvent.click(screen.getByRole("button", { name: /把「Effect」交给问一问/u }));
      expect(launches).toEqual([{ question: "Effect", autoSubmit: true }]);
    } finally {
      unsubscribe();
    }
  });
});

describe("reading-state and ReadingShelfDrawer", () => {
  it("tracks read IDs, toggles saved items, formats markdown, and confirms clear in two steps", () => {
    const itemInput: Omit<SavedReadingItem, "savedAt"> = {
      id: "news-1",
      title: "交互体验  重构笔记",
      href: "/ai-news/ux-refactor",
      section: "每日动态",
      date: "2026-12-19",
      summary: "保持克制与键盘可达性。",
    };

    const { result: readHook } = renderHook(() => ({
      read: useIsItemRead("read-entry-1"),
      unread: useIsItemRead("read-entry-2"),
    }));
    expect(readHook.current).toEqual({ read: false, unread: false });

    act(() => {
      markItemRead("read-entry-1");
    });
    expect(readHook.current).toEqual({ read: true, unread: false });
    expect(JSON.parse(localStorage.getItem("personal-site:read-ids") ?? "[]")).toEqual(["read-entry-1"]);

    expect(toggleSavedItem(itemInput)).toBe(true);
    const savedRaw = JSON.parse(localStorage.getItem("personal-site:reading-shelf") ?? "[]") as SavedReadingItem[];
    expect(savedRaw).toHaveLength(1);

    const origin = window.location.origin !== "null" ? window.location.origin : "";
    expect(formatShelfAsMarkdown(savedRaw)).toBe(
      `# 暂存夹\n\n- [ ] [交互体验 重构笔记](${origin}/ai-news/ux-refactor) — 每日动态 · 2026-12-19\n  保持克制与键盘可达性。\n`,
    );

    render(<ReadingShelfDrawer />);
    act(() => {
      openReadingShelf();
    });

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("交互体验 重构笔记")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "清空暂存夹" }));
    const confirmButton = within(dialog).getByRole("button", { name: "确认清空全部暂存条目" });
    expect(confirmButton.textContent).toBe("确认清空？");
    expect(within(dialog).getByText("交互体验 重构笔记")).toBeTruthy();

    fireEvent.click(confirmButton);
    expect(within(dialog).queryByText("交互体验 重构笔记")).toBeNull();
    expect(within(dialog).getByText(/还没有暂存的内容/u)).toBeTruthy();

    expect(toggleSavedItem(itemInput)).toBe(true);
    expect(toggleSavedItem(itemInput)).toBe(false);
    expect(localStorage.getItem("personal-site:reading-shelf")).toBeNull();
  });
});

describe("MediaLightbox", () => {
  it("switches images with ArrowRight, toggles zoom with + and 0, and closes on Escape", async () => {
    render(<MediaLightbox />);
    act(() => {
      openMediaLightbox([
        { url: "https://example.com/one.png", alt: "第一张图", width: 800, height: 600 },
        { url: "https://example.com/two.png", alt: "第二张图", width: 1200, height: 900 },
      ]);
    });

    const dialog = screen.getByRole("dialog");
    const visibleCaption = () =>
      Array.from(dialog.querySelectorAll("p")).find((node) => !node.classList.contains("sr-only"))?.textContent;
    expect(within(dialog).getByText("1 / 2")).toBeTruthy();
    expect(visibleCaption()).toBe("第一张图");
    expect(within(dialog).getByRole("button", { name: "切换缩放，当前为适应" }).textContent).toBe("适应");

    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(within(dialog).getByText("2 / 2")).toBeTruthy();
    expect(visibleCaption()).toBe("第二张图");

    fireEvent.keyDown(dialog, { key: "+" });
    expect(within(dialog).getByRole("button", { name: "切换缩放，当前为1:1" }).textContent).toBe("1:1");

    fireEvent.keyDown(dialog, { key: "0" });
    expect(within(dialog).getByRole("button", { name: "切换缩放，当前为适应" }).textContent).toBe("适应");

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("PromptWorkbench", () => {
  it("updates inline variable highlights live, copies compiled prompt, and switches views", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    stubClipboard(writeText);

    const { container } = render(
      <PromptWorkbench
        originalText="Write a concise summary for {{target_audience}}."
        translationText="为目标读者撰写简洁摘要。"
      />,
    );

    const emptyMark = container.querySelector("mark");
    expect(emptyMark?.getAttribute("data-filled")).toBe("false");
    expect(emptyMark?.textContent).toBe("{{target_audience}}");

    fireEvent.change(screen.getByLabelText("target audience"), { target: { value: "前端工程师" } });

    const filledMark = container.querySelector('mark[data-filled="true"]');
    expect(filledMark?.textContent).toBe("前端工程师");

    fireEvent.click(screen.getByRole("button", { name: "复制成品" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Write a concise summary for 前端工程师."));

    const panes = container.querySelector("[data-view]");
    expect(panes?.getAttribute("data-view")).toBe("both");

    fireEvent.click(screen.getByRole("button", { name: "仅原文" }));
    expect(panes?.getAttribute("data-view")).toBe("original");
    expect(screen.getByRole("region", { name: "原始内容" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "中文译文" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "仅译文" }));
    expect(panes?.getAttribute("data-view")).toBe("translation");
    expect(screen.queryByRole("region", { name: "原始内容" })).toBeNull();
    expect(screen.getByRole("region", { name: "中文译文" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "对照" }));
    expect(panes?.getAttribute("data-view")).toBe("both");
    expect(screen.getByRole("region", { name: "原始内容" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "中文译文" })).toBeTruthy();
  });
});

describe("ProfileReadingMode", () => {
  it("restores focus to the toggle button on expand and reacts to toggle event", () => {
    render(
      <>
        <main className="curation-home__feed" />
        <button type="button">外部按钮</button>
        <ProfileReadingMode />
      </>,
    );

    const toggleButton = screen.getByRole("button", { name: "收起左侧个人简介，进入沉浸阅读" });
    const otherButton = screen.getByRole("button", { name: "外部按钮" });

    fireEvent.click(toggleButton);
    expect(document.body.dataset.profileCollapsed).toBe("true");
    expect(toggleButton.getAttribute("aria-expanded")).toBe("false");
    expect(toggleButton.getAttribute("aria-label")).toBe("展开左侧个人简介");

    otherButton.focus();
    expect(document.activeElement).toBe(otherButton);

    fireEvent.click(toggleButton);
    expect(document.body.dataset.profileCollapsed).toBeUndefined();
    expect(toggleButton.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggleButton);

    act(() => {
      window.dispatchEvent(new CustomEvent("personal-site:toggle-reading-mode"));
    });
    expect(document.body.dataset.profileCollapsed).toBe("true");

    act(() => {
      window.dispatchEvent(new CustomEvent("personal-site:toggle-reading-mode"));
    });
    expect(document.body.dataset.profileCollapsed).toBeUndefined();
  });
});

describe("KeyboardNavigation", () => {
  it("suppresses shortcuts inside inputs, opens shortcuts on ?, and dispatches toggle event on f", () => {
    const onToggleReading = vi.fn();
    const onOpenShelf = vi.fn();
    window.addEventListener("personal-site:toggle-reading-mode", onToggleReading);
    window.addEventListener("personal-site:open-shelf", onOpenShelf);
    try {
      render(
        <>
          <main className="curation-home__feed">
            <article data-stream-item="">条目一</article>
            <article data-stream-item="">条目二</article>
          </main>
          <input aria-label="测试输入框" type="text" />
          <KeyboardNavigation />
        </>,
      );

      const input = screen.getByRole("textbox", { name: "测试输入框" });
      input.focus();
      for (const key of ["j", "k", "?", "f", "s"]) {
        fireEvent.keyDown(input, { key });
      }
      expect(document.querySelector('[data-kb-active="true"]')).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onToggleReading).not.toHaveBeenCalled();
      expect(onOpenShelf).not.toHaveBeenCalled();

      input.blur();
      fireEvent.keyDown(window, { key: "?" });
      expect(screen.getByRole("dialog", { name: "键盘快捷键" })).toBeTruthy();

      fireEvent.keyDown(window, { key: "?" });
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.keyDown(window, { key: "f" });
      expect(onToggleReading).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("personal-site:toggle-reading-mode", onToggleReading);
      window.removeEventListener("personal-site:open-shelf", onOpenShelf);
    }
  });
});

describe("OpenSourceRepositoryBrowser", () => {
  it("filters the tree, updates URL hash on line click, and launches ask with open-source scope", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/repository/tree")) {
        return jsonResponse({
          branch: "main",
          repository: "owner/repo",
          repositoryUrl: "https://github.com/owner/repo",
          truncated: false,
          entries: [
            { path: "src", type: "tree" },
            { path: "src/index.ts", type: "blob", size: 120 },
            { path: "README.md", type: "blob", size: 512 },
          ],
        });
      }
      if (url.includes("/repository/file?path=src%2Findex.ts")) {
        return jsonResponse({
          binary: false,
          branch: "main",
          content: "export const alpha = 1;\nexport const beta = 2;\nexport const gamma = 3;\n",
          fileUrl: "https://github.com/owner/repo/blob/main/src/index.ts",
          path: "src/index.ts",
        });
      }
      return jsonResponse({ error: `unexpected url: ${url}` }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const launches: AskLaunchPayload[] = [];
    const unsubscribe = subscribeAskLaunch((payload) => launches.push(payload));
    try {
      render(
        <OpenSourceRepositoryBrowser
          active
          repository="owner/repo"
          repositoryUrl="https://github.com/owner/repo"
          slug="owner-repo"
        />,
      );

      const filterInput = await screen.findByRole("textbox", { name: "过滤文件路径" });
      expect(screen.getByRole("button", { name: /README\.md/u })).toBeTruthy();

      fireEvent.change(filterInput, { target: { value: "index" } });
      expect(screen.getByText("1 个匹配")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /README\.md/u })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: /index\.ts/u }));
      expect(await screen.findByText("export const beta = 2;")).toBeTruthy();
      expect(window.location.hash).toBe("#file=src%2Findex.ts");

      fireEvent.click(screen.getByRole("button", { name: "解读此文件" }));
      expect(launches[0]).toEqual({
        autoSubmit: false,
        contextLabel: "owner/repo · src/index.ts",
        contextSnippet: "export const alpha = 1;\nexport const beta = 2;\nexport const gamma = 3;",
        question: "",
        scope: "open-source",
      });

      fireEvent.click(screen.getByRole("button", { name: "选择第 2 行" }));
      expect(window.location.hash).toBe("#file=src%2Findex.ts&L2");

      fireEvent.click(screen.getByRole("button", { name: "解读第 2 行" }));
      expect(launches[1]).toEqual({
        autoSubmit: false,
        contextLabel: "owner/repo · src/index.ts#L2",
        contextSnippet: "export const beta = 2;",
        question: "",
        scope: "open-source",
      });
    } finally {
      unsubscribe();
    }
  });
});

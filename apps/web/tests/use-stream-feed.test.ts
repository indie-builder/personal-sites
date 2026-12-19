import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { requestStreamPage, useStreamFeed } from "../src/components/use-stream-feed";

type TestItem = { id: string };

const FALLBACK = "暂时无法加载更多策展内容。";

function stubFetchOnce(impl: () => Promise<Response>) {
  const fetchMock = vi.fn(impl);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function jsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    ...init,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("requestStreamPage", () => {
  it("返回成功分页负载，并带超时中止信号发起请求", async () => {
    const payload = { hasMore: true, items: [{ id: "b" }] };
    const fetchMock = stubFetchOnce(async () => jsonResponse(payload));

    const result = await requestStreamPage<TestItem>("/api/curation?offset=1&limit=1", FALLBACK);

    expect(result).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    {
      expected: FALLBACK,
      name: "网关返回 HTML 错误页时回落兜底文案，不泄漏解析错误",
      respond: () => new Response("<html>502 Bad Gateway</html>", { status: 502 }),
    },
    {
      expected: "策展内容暂时不可用。",
      name: "非 2xx 且服务端给出 error 时原样展示服务端文案",
      respond: () => jsonResponse({ error: "策展内容暂时不可用。" }, { status: 500 }),
    },
    {
      expected: FALLBACK,
      name: "非 2xx 且响应体不是 JSON 时回落兜底文案",
      respond: () => new Response("Service Unavailable", { status: 503 }),
    },
    {
      expected: FALLBACK,
      name: "2xx 但响应体不是 JSON 时回落兜底文案",
      respond: () => new Response("<html>unexpected</html>"),
    },
    {
      expected: FALLBACK,
      name: "2xx 但负载形状非法（缺 items/hasMore）时回落兜底文案",
      respond: () => jsonResponse({}),
    },
    {
      expected: FALLBACK,
      name: "2xx 但 items 不是数组时回落兜底文案",
      respond: () => jsonResponse({ hasMore: false, items: "oops" }),
    },
    {
      expected: FALLBACK,
      name: "非 2xx 且 error 为空串时回落兜底文案",
      respond: () => jsonResponse({ error: "" }, { status: 500 }),
    },
    {
      expected: FALLBACK,
      name: "非 2xx 且 error 非字符串时回落兜底文案",
      respond: () => jsonResponse({ error: { message: "boom" } }, { status: 500 }),
    },
    {
      expected: FALLBACK,
      name: "网络中断回落兜底文案，不暴露 Failed to fetch",
      respond: () => {
        throw new TypeError("Failed to fetch");
      },
    },
    {
      expected: FALLBACK,
      name: "请求超时回落兜底文案",
      respond: () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    },
  ])("$name", async ({ expected, respond }) => {
    stubFetchOnce(async () => respond());

    const result = await requestStreamPage<TestItem>("/api/curation?offset=20&limit=20", FALLBACK);

    expect(result).toBe(expected);
  });
});

describe("useStreamFeed pagination cursor", () => {
  const noopSnapshot = {
    read: () => null,
    to: (state: object) => state,
    write: () => {},
  };

  it("advances a step-aligned raw offset even when live-feed deduplication shrinks items.length, and preserves offset on retry", async () => {
    const requestedUrls: string[] = [];
    const responses = [
      // Page 2 overlaps item "2" with page 1 -> deduplicated items.length becomes 3, not 4.
      () => jsonResponse({ hasMore: true, items: [{ id: "2" }, { id: "3" }] }),
      // Page 3 fails once -> retry must keep offset=4.
      () => new Response("upstream error", { status: 500 }),
      // Retry succeeds at offset=4.
      () => jsonResponse({ hasMore: false, items: [{ id: "4" }, { id: "5" }] }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        requestedUrls.push(String(input));
        return responses.shift()!();
      }),
    );

    const { result } = renderHook(() =>
      useStreamFeed<TestItem>({
        apiPath: "/api/ai-news",
        initialHasMore: true,
        initialItems: [{ id: "1" }, { id: "2" }],
        loadErrorMessage: FALLBACK,
        pageSize: 2,
        snapshot: noopSnapshot,
      }),
    );

    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.items.map((item) => item.id)).toEqual(["1", "2", "3"]);

    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.loadError).toBe(FALLBACK);

    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.items.map((item) => item.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(result.current.hasMore).toBe(false);
    expect(requestedUrls).toEqual([
      "/api/ai-news?offset=2&limit=2",
      "/api/ai-news?offset=4&limit=2",
      "/api/ai-news?offset=4&limit=2",
    ]);
  });

  it("coalesces snapshot writes asynchronously and flushes on unmount", async () => {
    vi.useFakeTimers();
    const writes: unknown[] = [];
    const snapshot = {
      read: () => null,
      to: (state: object) => state,
      write: (value: object) => writes.push(value),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ hasMore: true, items: [{ id: "3" }, { id: "4" }] })),
    );

    const { result, unmount } = renderHook(() =>
      useStreamFeed<TestItem>({
        apiPath: "/api/ai-news",
        initialHasMore: true,
        initialItems: [{ id: "1" }, { id: "2" }],
        loadErrorMessage: FALLBACK,
        pageSize: 2,
        snapshot,
      }),
    );

    // Open write gate (setTimeout 0).
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    await act(async () => {
      await result.current.loadMore();
    });
    // Deferred: should not have serialized synchronously inside render/effect.
    expect(writes).toHaveLength(0);

    // Unmount flushes final state immediately.
    unmount();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ hasMore: true, items: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }] });
    vi.useRealTimers();
  });
});

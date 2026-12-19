// @vitest-environment node
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getPublicDatabase } from "../src/lib/public-database";
import { limitMediaStream, Route } from "../src/routes/api/x-media";

// vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
type MediaHandler = (ctx: { request: Request }) => Response | Promise<Response>;
const { GET, HEAD } = Route.options.server!.handlers as { GET: MediaHandler; HEAD: MediaHandler };

const urlRowSchema = Schema.Struct({ url: Schema.String });
const videoUrl = Schema.decodeUnknownSync(urlRowSchema)(
  getPublicDatabase()
    .prepare(
      `SELECT json_extract(m.value, '$.videoUrl') AS url
       FROM curation_items, json_each(content_json, '$.media') AS m
       WHERE json_extract(m.value, '$.videoUrl') LIKE 'https://video.twimg.com/amplify_video/%'
       LIMIT 1`,
    )
    .get(),
).url;
const gifVideoUrl = Schema.decodeUnknownSync(urlRowSchema)(
  getPublicDatabase()
    .prepare(
      `SELECT json_extract(m.value, '$.videoUrl') AS url
       FROM curation_items, json_each(content_json, '$.media') AS m
       WHERE json_extract(m.value, '$.videoUrl') LIKE 'https://video.twimg.com/tweet_video/%'
       LIMIT 1`,
    )
    .get(),
).url;

afterEach(() => vi.restoreAllMocks());

function upstreamBody(status: number, headers?: HeadersInit) {
  const cancel = vi.fn();
  const resolvedHeaders = new Headers(headers);
  if (status >= 200 && status < 300 && !resolvedHeaders.has("content-type")) {
    resolvedHeaders.set("content-type", "video/mp4");
  }
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("video-bytes")); },
    cancel,
  }), { status, headers: resolvedHeaders });
  return { response, cancel };
}

it.each([
  null,
  "https://evil.example.com/file.mp4",
  "https://pbs.twimg.com/media/test.jpg",
  "https://video.twimg.com/other/1/video.mp4",
  "https://video.twimg.com:8443/amplify_video/1/vid/avc1/1280x720/video.mp4",
  "https://user:pass@video.twimg.com/amplify_video/1/vid/avc1/1280x720/video.mp4",
])("cancels a rejected redirect body for location %s", async (location) => {
  const first = upstreamBody(302, location ? { location } : undefined);
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(first.response);
  const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`) });
  expect(response.status).toBe(502);
  expect(first.cancel).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("cancels the first redirect before following it and leaves the returned body readable", async () => {
  const first = upstreamBody(302, { location: videoUrl });
  const second = upstreamBody(200);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(first.response).mockImplementationOnce(async () => {
    expect(first.cancel).toHaveBeenCalledTimes(1);
    return second.response;
  });
  const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`) });
  expect(response.status).toBe(200);
  expect(second.cancel).not.toHaveBeenCalled();
  const reader = response.body?.getReader();
  expect(reader).toBeDefined();
  expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("video-bytes");
  await reader?.cancel();
  expect(second.cancel).toHaveBeenCalledTimes(1);
});

it("cancels both discarded bodies when the second hop also redirects", async () => {
  const first = upstreamBody(302, { location: videoUrl });
  const second = upstreamBody(307, { location: videoUrl });
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
  const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`) });
  expect(response.status).toBe(502);
  expect(first.cancel).toHaveBeenCalledTimes(1);
  expect(second.cancel).toHaveBeenCalledTimes(1);
});

it("keeps the request signal attached to the actual fetch after headers arrive", async () => {
  const upstream = upstreamBody(200);
  let transportSignal: AbortSignal | null | undefined;
  const stopped = vi.fn();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    transportSignal = init?.signal;
    transportSignal?.addEventListener("abort", stopped, { once: true });
    return upstream.response;
  });
  const controller = new AbortController();
  const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`, { signal: controller.signal }) });
  expect(upstream.cancel).not.toHaveBeenCalled();
  controller.abort();
  expect(transportSignal?.aborted).toBe(true);
  expect(stopped).toHaveBeenCalledTimes(1);
  await response.body?.cancel();
});

it("preserves successful HEAD responses without cancelling a nonexistent body", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { headers: { "content-length": "10", "content-type": "video/mp4" } }),
  );
  const response = await HEAD({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`) });
  expect(response.status).toBe(200);
  expect(response.body).toBeNull();
  expect(response.headers.get("content-length")).toBe("10");
});

describe("x-media route", () => {
  it("proxies an allowed curated X MP4 and preserves range playback headers", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("video-bytes", {
        headers: {
          "accept-ranges": "bytes",
          "content-range": "bytes 0-9/10",
          "content-type": "video/mp4; charset=utf-8",
        },
        status: 206,
      }),
    );
    const request = new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`, {
      headers: { range: "bytes=0-9" },
    });

    const response = await GET({ request });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("video/mp4; charset=utf-8");
    expect(response.headers.get("content-range")).toBe("bytes 0-9/10");
    expect(fetchMock).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
      headers: expect.any(Headers),
      method: "GET",
    }));
    expect(((fetchMock.mock.calls[0][1] as RequestInit).headers as Headers).get("range")).toBe("bytes=0-9");
  });

  it("proxies curated animated GIF tweet_video URLs present in curation.sqlite", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("gif-bytes", { headers: { "content-type": "video/mp4" }, status: 200 }),
    );
    const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(gifVideoUrl)}`) });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("gif-bytes");
  });

  it.each([
    "http://localhost/api/x-media?url=https%3A%2F%2Fexample.com%2Ffile.mp4",
    "http://localhost/api/x-media?url=https%3A%2F%2Fvideo.twimg.com%2Famplify_video%2F1%2Fvid%2Favc1%2F1280x720%2Fvideo.mp4%3Ftag%3D1",
    `http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}&cb=123`,
    `http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}&url=${encodeURIComponent(videoUrl)}`,
    `http://localhost/api/x-media?url=${encodeURIComponent(videoUrl.replace("video.twimg.com", "video.twimg.com:8443"))}`,
    `http://localhost/api/x-media?url=${encodeURIComponent(videoUrl.replace("https://", "https://user:pass@"))}`,
  ])("rejects uncurated or malformed request URL %s with cached 400", async (requestUrl) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await GET({ request: new Request(requestUrl) });

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
    await expect(response.json()).resolves.toEqual({ error: "不支持的视频地址。" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["bytes=0-9", "bytes=0-9"],
    ["bytes=1024-", "bytes=1024-"],
    ["bytes=-512", "bytes=-512"],
  ])("forwards valid single Range header %s", async (inputRange, expectedRange) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("chunk", { headers: { "content-type": "video/mp4" }, status: 206 }),
    );
    const response = await GET({
      request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`, {
        headers: { range: inputRange },
      }),
    });
    expect(response.status).toBe(206);
    expect(((fetchMock.mock.calls[0][1] as RequestInit).headers as Headers).get("range")).toBe(expectedRange);
  });

  it.each([
    "bytes=0-1, 2-3",
    "bytes=10-5",
    "bytes=-0",
    "items=0-5",
    "bytes=abc-def",
    "",
  ])("rejects invalid or multi-range Range header %j with cached 400", async (badRange) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await GET({
      request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`, {
        headers: { range: badRange },
      }),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
    await expect(response.json()).resolves.toEqual({ error: "不支持的 Range 请求头。" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("x-media route error contract", () => {
  it("follows a single redirect that stays on video.twimg.com MP4 path", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://video.twimg.com/amplify_video/1/vid/avc1/1280x720/video.mp4" } }))
      .mockResolvedValueOnce(new Response("video-bytes", { headers: { "content-type": "video/mp4" }, status: 200 }));
    const request = new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`);

    const response = await GET({ request });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects redirects leaving the video CDN with a JSON 502", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://evil.example.com/file.mp4" } }),
    );
    const request = new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`);

    const response = await GET({ request });

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: "视频地址的重定向目标不受支持。" });
  });

  it.each([null, "text/html", "application/octet-stream", "image/jpeg"])(
    "rejects non-mp4 upstream content-type %s with 502 and cancels body",
    async (contentType) => {
      const cancel = vi.fn();
      const responseMock = new Response(
        new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode("not-video")); },
          cancel,
        }),
        { status: 200, headers: contentType ? { "content-type": contentType } : undefined },
      );
      vi.spyOn(globalThis, "fetch").mockResolvedValue(responseMock);

      const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`) });
      expect(response.status).toBe(502);
      expect(cancel).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects oversized upstream Content-Length with cached 413 and cancels body", async () => {
    const upstream = upstreamBody(200, {
      "content-length": String(200 * 1024 * 1024),
      "content-type": "video/mp4",
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(upstream.response);

    const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`) });
    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
  });

  it("aborts and cancels the upstream reader when streamed bytes exceed the ceiling", async () => {
    const cancel = vi.fn();
    const onOverflow = vi.fn();
    let sent = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(6));
        if (sent >= 5) controller.close();
      },
      cancel,
    }, { highWaterMark: 0 });
    const bounded = limitMediaStream(source, 10, onOverflow);
    const reader = bounded.getReader();

    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(first.value?.byteLength).toBe(6);
    await expect(reader.read()).rejects.toThrow("视频体积超出代理限制。");
    expect(onOverflow).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(sent).toBe(2);
  });

  it("returns cached 404 when upstream returns 404 and cancels upstream body", async () => {
    const upstream = upstreamBody(404, { "content-type": "text/html" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(upstream.response);

    const response = await GET({ request: new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`) });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
  });

  it("returns a JSON 502 when the upstream connection fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const request = new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`);

    const response = await GET({ request });

    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({ error: "视频源暂时无法连接。" });
  });

  it("returns a JSON 502 when upstream headers do not arrive before the timeout", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
      );
      const request = new Request(`http://localhost/api/x-media?url=${encodeURIComponent(videoUrl)}`);
      const pending = GET({ request });

      await vi.advanceTimersByTimeAsync(15_000);
      const response = await pending;

      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toEqual({ error: "视频源暂时无法连接。" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the same JSON error contract for HEAD requests", async () => {
    const response = await HEAD({ request: new Request("http://localhost/api/x-media?url=https%3A%2F%2Fexample.com%2Ffile.mp4") });

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
    await expect(response.json()).resolves.toEqual({ error: "不支持的视频地址。" });
  });
});

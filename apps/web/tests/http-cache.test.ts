// @vitest-environment node
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveLocalDataFile } from "../src/lib/bundled-file";
import {
  buildCachedHttpResponse,
  createCachedPayload,
  HttpResponseCache,
  matchesIfNoneMatch,
} from "../src/server/http-cache";
import { clearSsrHtmlCache, handleServerRequest, resolveSsrHtmlCacheTtlMs } from "../src/server";

afterEach(() => {
  clearSsrHtmlCache();
  vi.unstubAllEnvs();
});

describe("http-cache & ETag/compression helpers", () => {
  it("matches weak and strong If-None-Match headers", () => {
    const etag = 'W/"10-0123456789abcdef"';
    expect(matchesIfNoneMatch(etag, etag)).toBe(true);
    expect(matchesIfNoneMatch('"10-0123456789abcdef"', etag)).toBe(true);
    expect(matchesIfNoneMatch('"other", W/"10-0123456789abcdef"', etag)).toBe(true);
    expect(matchesIfNoneMatch("*", etag)).toBe(true);
    expect(matchesIfNoneMatch('"different"', etag)).toBe(false);
    expect(matchesIfNoneMatch(null, etag)).toBe(false);
  });

  it("serves brotli, gzip, identity, HEAD, and 304 responses accurately", async () => {
    vi.stubEnv("VERCEL", "0");
    const raw = JSON.stringify({ items: Array.from({ length: 80 }, (_, index) => ({ id: `item-${index}`, text: "repeatable-content" })) });
    const payload = createCachedPayload(raw, {
      headers: {
        "Cache-Control": "public, s-maxage=300",
        "Content-Type": "application/json",
      },
    });

    const brRes = buildCachedHttpResponse(
      new Request("http://localhost/api/curation", { headers: { "accept-encoding": "gzip, deflate, br" } }),
      payload,
    );
    expect(brRes.status).toBe(200);
    expect(brRes.headers.get("content-encoding")).toBe("br");
    expect(brRes.headers.get("vary")).toBe("Accept-Encoding");
    expect(brRes.headers.get("etag")).toBe(payload.etag);
    expect(brotliDecompressSync(Buffer.from(await brRes.arrayBuffer())).toString("utf8")).toBe(raw);

    const gzRes = buildCachedHttpResponse(
      new Request("http://localhost/api/curation", { headers: { "accept-encoding": "gzip" } }),
      payload,
    );
    expect(gzRes.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(Buffer.from(await gzRes.arrayBuffer())).toString("utf8")).toBe(raw);

    const notModified = buildCachedHttpResponse(
      new Request("http://localhost/api/curation", { headers: { "if-none-match": payload.etag } }),
      payload,
    );
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(payload.etag);
    expect(notModified.headers.get("cache-control")).toBe("public, s-maxage=300");
    expect(await notModified.text()).toBe("");

    const headRes = buildCachedHttpResponse(
      new Request("http://localhost/api/curation", { method: "HEAD" }),
      payload,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-length")).toBe(String(payload.body.byteLength));
    expect(await headRes.text()).toBe("");
  });

  it("evicts LRU entries and deduplicates concurrent in-flight fills", async () => {
    const cache = new HttpResponseCache(2);
    const makePayload = (value: string) => createCachedPayload(value, { headers: { "Content-Type": "text/plain" } });

    let calls = 0;
    const [a1, a2] = await Promise.all([
      cache.getOrFill("a", 60_000, async () => {
        calls += 1;
        await Promise.resolve();
        return makePayload("A");
      }, { bypassCache: false }),
      cache.getOrFill("a", 60_000, async () => {
        calls += 1;
        return makePayload("A2");
      }, { bypassCache: false }),
    ]);
    expect(calls).toBe(1);
    expect(a1?.etag).toBe(a2?.etag);

    await cache.getOrFill("b", 60_000, async () => makePayload("B"), { bypassCache: false });
    // Touch "a" so "b" becomes LRU
    expect(cache.peek("a")).not.toBeNull();
    await cache.getOrFill("c", 60_000, async () => makePayload("C"), { bypassCache: false });
    expect(cache.peek("b")).toBeNull();
    expect(cache.peek("a")).not.toBeNull();
    expect(cache.peek("c")).not.toBeNull();
  });
});

describe("SSR HTML response cache (src/server.ts)", () => {
  it("classifies public stateless HTML routes vs bypassed routes accurately", () => {
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/"))).toBe(120_000);
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/ai-news"))).toBe(120_000);
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/ai-news/abc_123"))).toBe(120_000);
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/curation"))).toBe(Number.POSITIVE_INFINITY);
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/prompts?tag=%E6%8F%90%E7%A4%BA%E8%AF%8D"))).toBe(Number.POSITIVE_INFINITY);
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/open-source/repo-1"))).toBe(Number.POSITIVE_INFINITY);

    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/?cb=1"))).toBeNull();
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/prompts?tag=a&cb=1"))).toBeNull();
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/api/curation"))).toBeNull();
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/_serverFn/test"))).toBeNull();
    expect(resolveSsrHtmlCacheTtlMs(new URL("http://localhost/sitemap.xml"))).toBeNull();
  });

  it("caches 200 HTML with single-flight dedup and skips errors, non-HTML, and Set-Cookie", async () => {
    vi.stubEnv("VERCEL", "0");
    const html = `<!doctype html><html><body>${"ok ".repeat(500)}</body></html>`;
    const delegate = vi.fn(async () =>
      new Response(html, {
        headers: { "Cache-Control": "public, s-maxage=300", "Content-Type": "text/html; charset=utf-8" },
        status: 200,
      }),
    );

    const [r1, r2] = await Promise.all([
      handleServerRequest(new Request("http://localhost/curation"), delegate, { bypassCache: false }),
      handleServerRequest(new Request("http://localhost/curation"), delegate, { bypassCache: false }),
    ]);
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(r1.status).toBe(200);
    expect(await r1.text()).toBe(html);
    expect(await r2.text()).toBe(html);
    const etag = r2.headers.get("etag");
    expect(etag).toBeTruthy();

    const r3 = await handleServerRequest(
      new Request("http://localhost/curation", { headers: { "if-none-match": etag! } }),
      delegate,
      { bypassCache: false },
    );
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(r3.status).toBe(304);

    // Stream error boundary HTML must never be cached
    const errorDelegate = vi.fn(async () =>
      new Response('<div class="curation-home__stream-error">failed</div>', {
        headers: { "Content-Type": "text/html; charset=utf-8" },
        status: 200,
      }),
    );
    const e1 = await handleServerRequest(new Request("http://localhost/douyin"), errorDelegate, { bypassCache: false });
    await e1.text();
    await Promise.resolve();
    const e2 = await handleServerRequest(new Request("http://localhost/douyin"), errorDelegate, { bypassCache: false });
    await e2.text();
    expect(errorDelegate).toHaveBeenCalledTimes(2);

    // Set-Cookie responses must never be cached
    const cookieDelegate = vi.fn(async () =>
      new Response("<html>private</html>", {
        headers: { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": "sid=1" },
        status: 200,
      }),
    );
    await handleServerRequest(new Request("http://localhost/design"), cookieDelegate, { bypassCache: false });
    await handleServerRequest(new Request("http://localhost/design"), cookieDelegate, { bypassCache: false });
    expect(cookieDelegate).toHaveBeenCalledTimes(2);
  });

  it("streams the first HTML chunk immediately on cache miss and serves cached ETag afterwards", async () => {
    vi.stubEnv("VERCEL", "0");
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const delegate = vi.fn(async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
          },
        }),
        {
          headers: { "Cache-Control": "public, s-maxage=300", "Content-Type": "text/html; charset=utf-8" },
          status: 200,
        },
      ),
    );

    const miss = await handleServerRequest(new Request("http://localhost/open-source"), delegate, { bypassCache: false });
    const reader = miss.body!.getReader();
    controller.enqueue(encoder.encode("<!doctype html><html><body>shell"));
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    expect(decoder.decode(firstChunk.value)).toBe("<!doctype html><html><body>shell");

    // Finish the stream so background caching can commit.
    controller.enqueue(encoder.encode("<main>feed</main></body></html>"));
    controller.close();
    const secondChunk = await reader.read();
    expect(decoder.decode(secondChunk.value)).toBe("<main>feed</main></body></html>");
    while (!(await reader.read()).done) {
      // drain
    }

    // Flush background cacheStream reader.
    await new Promise((resolve) => setTimeout(resolve, 10));

    const hit = await handleServerRequest(new Request("http://localhost/open-source"), delegate, { bypassCache: false });
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(hit.status).toBe(200);
    expect(hit.headers.get("etag")).toBeTruthy();
    expect(await hit.text()).toBe("<!doctype html><html><body>shell<main>feed</main></body></html>");
  });
});

describe("resolveLocalDataFile allowlist", () => {
  it("only resolves allowlisted public server data filenames", () => {
    expect(resolveLocalDataFile("../data/sensitive/private.txt")).toBeNull();
    expect(resolveLocalDataFile("package.json")).toBeNull();
  });
});

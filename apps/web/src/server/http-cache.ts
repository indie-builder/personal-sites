import "@tanstack/react-start/server-only";

import { createHash } from "node:crypto";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";

export type CachedPayload = {
  body: Uint8Array<ArrayBuffer>;
  br?: Uint8Array<ArrayBuffer>;
  etag: string;
  gzip?: Uint8Array<ArrayBuffer>;
  headers: ReadonlyArray<readonly [string, string]>;
  status: number;
};

type CacheEntry = {
  expiresAt: number;
  payload: CachedPayload;
};

const COMPRESS_MIN_BYTES = 1_024;
const BROTLI_OPTIONS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };
const textEncoder = new TextEncoder();

export function isHttpCacheDisabled(): boolean {
  const viteDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  return (
    viteDev
    || process.env.VITEST === "true"
    || process.env.NODE_ENV === "test"
    || process.env.NODE_ENV === "development"
  );
}

export function computeWeakEtag(body: Uint8Array): string {
  const digest = createHash("sha1").update(body).digest("hex").slice(0, 16);
  return `W/"${body.byteLength.toString(16)}-${digest}"`;
}

function normalizeTag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") || trimmed.startsWith("w/") ? trimmed.slice(2).trim() : trimmed;
}

export function matchesIfNoneMatch(headerValue: string | null, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;
  const target = normalizeTag(etag);
  for (const candidate of trimmed.split(",")) {
    if (normalizeTag(candidate) === target) return true;
  }
  return false;
}

function acceptsEncoding(acceptEncoding: string | null, encoding: "br" | "gzip"): boolean {
  if (!acceptEncoding) return false;
  for (const part of acceptEncoding.toLowerCase().split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName?.trim();
    if (name !== encoding && name !== "*") continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.trim().split("=");
      if (key?.trim() === "q" && value !== undefined) {
        const parsed = Number(value.trim());
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q > 0) return true;
    if (name === encoding) return false;
  }
  return false;
}

function toArrayBufferBytes(input: Uint8Array | Buffer): Uint8Array<ArrayBuffer> {
  if (input instanceof Uint8Array && input.buffer instanceof ArrayBuffer && !Buffer.isBuffer(input)) {
    return input as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  return copy;
}

export function createCachedPayload(
  body: string | Uint8Array | Buffer,
  init: { headers: HeadersInit; status?: number },
): CachedPayload {
  const bytes = typeof body === "string" ? textEncoder.encode(body) : toArrayBufferBytes(body);
  const normalizedHeaders: Array<readonly [string, string]> = [];
  new Headers(init.headers).forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "content-length" || lower === "content-encoding" || lower === "etag") return;
    normalizedHeaders.push([key, value]);
  });
  return {
    body: bytes,
    etag: computeWeakEtag(bytes),
    headers: normalizedHeaders,
    status: init.status ?? 200,
  };
}

function appendVary(headers: Headers, token: string) {
  const existing = headers.get("vary");
  if (!existing) {
    headers.set("vary", token);
    return;
  }
  const values = existing.split(",").map((part) => part.trim().toLowerCase());
  if (!values.includes(token.toLowerCase()) && !values.includes("*")) {
    headers.set("vary", `${existing}, ${token}`);
  }
}

export function buildCachedHttpResponse(
  request: Request,
  payload: CachedPayload,
  options: { compressible?: boolean } = {},
): Response {
  const compressible = options.compressible !== false;
  const dynamicCompress = compressible && process.env.VERCEL !== "1";

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), payload.etag)) {
    const headers = new Headers();
    for (const [key, value] of payload.headers) {
      const lower = key.toLowerCase();
      if (lower === "content-type") continue;
      headers.append(key, value);
    }
    headers.set("etag", payload.etag);
    if (dynamicCompress) appendVary(headers, "Accept-Encoding");
    return new Response(null, { headers, status: 304 });
  }

  const headers = new Headers();
  for (const [key, value] of payload.headers) {
    headers.append(key, value);
  }
  headers.set("etag", payload.etag);

  let encodedBody = payload.body;
  if (dynamicCompress) {
    appendVary(headers, "Accept-Encoding");
    if (payload.body.byteLength >= COMPRESS_MIN_BYTES) {
      const acceptEncoding = request.headers.get("accept-encoding");
      if (acceptsEncoding(acceptEncoding, "br")) {
        payload.br ??= toArrayBufferBytes(brotliCompressSync(payload.body, BROTLI_OPTIONS));
        if (payload.br.byteLength < payload.body.byteLength) {
          encodedBody = payload.br;
          headers.set("content-encoding", "br");
        }
      } else if (acceptsEncoding(acceptEncoding, "gzip")) {
        payload.gzip ??= toArrayBufferBytes(gzipSync(payload.body, { level: 6 }));
        if (payload.gzip.byteLength < payload.body.byteLength) {
          encodedBody = payload.gzip;
          headers.set("content-encoding", "gzip");
        }
      }
    }
  }

  headers.set("content-length", String(encodedBody.byteLength));
  if (request.method === "HEAD") {
    return new Response(null, { headers, status: payload.status });
  }
  return new Response(encodedBody, { headers, status: payload.status });
}

export class HttpResponseCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<CachedPayload | null>>();
  private readonly maxEntries: number;

  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }

  clear() {
    this.entries.clear();
    this.inFlight.clear();
  }

  peek(key: string, now = Date.now()): CachedPayload | null {
    return this.getFresh(key, now);
  }

  set(key: string, payload: CachedPayload, ttlMs: number, now = Date.now()) {
    this.put(key, payload, ttlMs, now);
  }

  private getFresh(key: string, now: number): CachedPayload | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return null;
    }
    // 命中时移到队尾维持 LRU 顺序。
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.payload;
  }

  private put(key: string, payload: CachedPayload, ttlMs: number, now: number) {
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    const expiresAt = Number.isFinite(ttlMs) ? now + ttlMs : Number.POSITIVE_INFINITY;
    this.entries.set(key, { expiresAt, payload });
  }

  async getOrFill(
    key: string,
    ttlMs: number,
    fill: () => Promise<CachedPayload | null>,
    options: { bypassCache?: boolean } = {},
  ): Promise<CachedPayload | null> {
    if (options.bypassCache ?? isHttpCacheDisabled()) {
      return fill();
    }

    const now = Date.now();
    const cached = this.getFresh(key, now);
    if (cached) return cached;

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const pending = fill()
      .then((payload) => {
        if (payload) this.put(key, payload, ttlMs, Date.now());
        return payload;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, pending);
    return pending;
  }
}

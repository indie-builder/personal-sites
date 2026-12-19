import { createFileRoute } from "@tanstack/react-router";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { resolveLocalDataFile } from "@/lib/bundled-file";
import { buildCachedHttpResponse, createCachedPayload, type CachedPayload } from "@/server/http-cache";

const NEGATIVE_CACHE_CONTROL = "public, s-maxage=60";
const OG_CACHE_CONTROL = "public, max-age=3600, s-maxage=31536000, stale-while-revalidate=604800";

let cachedPayloadPromise: Promise<CachedPayload> | null = null;

async function loadOpenGraphImage(): Promise<CachedPayload> {
  const filePath = resolveLocalDataFile("opengraph-image.png") ?? path.join(process.cwd(), "assets/opengraph-image.png");
  const png = await readFile(filePath);
  return createCachedPayload(new Uint8Array(png), {
    headers: {
      "Cache-Control": OG_CACHE_CONTROL,
      "Content-Type": "image/png",
    },
  });
}

// 站点分享图在构建期预生成为 PNG，运行期零 satori/resvg 计算，每实例只读一次磁盘并在内存中复用 ETag。
function getOpenGraphImagePayload(): Promise<CachedPayload> {
  if (!cachedPayloadPromise) {
    cachedPayloadPromise = loadOpenGraphImage().catch((error) => {
      cachedPayloadPromise = null;
      throw error;
    });
  }
  return cachedPayloadPromise;
}

export const Route = createFileRoute("/opengraph-image")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size > 0) {
          return new Response("invalid query parameters", {
            status: 400,
            headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL },
          });
        }
        try {
          const payload = await getOpenGraphImagePayload();
          // PNG 本身已压缩，关闭动态 gzip/br，仅提供 ETag / 304 与零拷贝内存响应。
          return buildCachedHttpResponse(request, payload, { compressible: false });
        } catch (error) {
          console.error("读取站点分享图失败", error);
          return new Response("opengraph image unavailable", { status: 500 });
        }
      },
    },
  },
});

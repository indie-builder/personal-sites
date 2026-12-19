import { createFileRoute } from "@tanstack/react-router";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";

import { bundledFont } from "@/lib/bundled-file";
import { buildCachedHttpResponse, createCachedPayload, type CachedPayload } from "@/server/http-cache";

const SIZE = { width: 1200, height: 630 } as const;
const NEGATIVE_CACHE_CONTROL = "public, s-maxage=60";
const OG_CACHE_CONTROL = "public, s-maxage=86400, stale-while-revalidate=604800";

let cachedPayloadPromise: Promise<CachedPayload> | null = null;

// 内嵌字体的运行时读取：生产构建走 serverDir/data/ 随产物打包的字体，dev 落回磁盘路径。
async function loadOgFont(): Promise<Buffer> {
  const bundled = bundledFont();
  if (bundled) return bundled;
  return readFile(path.join(process.cwd(), "assets/fonts/noto-sans-sc-og.ttf"));
}

// 原 next/og ImageResponse 的等价物：satori 出 SVG，resvg 栅格化为 PNG。
// satori 要求每个节点显式 display:flex，样式树与迁移前保持一致。
async function renderOpenGraphImage(): Promise<CachedPayload> {
  const font = await loadOgFont();
  const svg = await satori(
    <div
      style={{
        alignItems: "stretch",
        background: "#f8f8f8",
        color: "#1c1c1e",
        display: "flex",
        fontFamily: "Noto Sans SC",
        height: "100%",
        padding: "72px",
        width: "100%",
      }}
    >
      <div style={{ borderLeft: "2px solid #1c1c1e", display: "flex", flexDirection: "column", justifyContent: "space-between", paddingLeft: "44px", width: "100%" }}>
        <div style={{ display: "flex", fontSize: 28, letterSpacing: "0.08em" }}>CHEN YUAN · AGENT ENGINEERING</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 76, fontWeight: 600, letterSpacing: "-0.05em" }}>运行中的工程档案</div>
          <div style={{ color: "#656568", display: "flex", fontSize: 30, marginTop: "24px" }}>持续输入 · 独立判断 · 真实构建</div>
        </div>
        <div style={{ display: "flex", fontSize: 24 }}>default-coder.lovemyrmb.cn</div>
      </div>
    </div>,
    {
      ...SIZE,
      fonts: [{ data: font, name: "Noto Sans SC", style: "normal", weight: 600 }],
    },
  );
  const rendered = new Resvg(svg, { fitTo: { mode: "width", value: SIZE.width } }).render().asPng();
  return createCachedPayload(new Uint8Array(rendered), {
    headers: {
      "Cache-Control": OG_CACHE_CONTROL,
      "Content-Type": "image/png",
    },
  });
}

// 站点分享图随部署静态冻结：每个冷启动实例只栅格化一次并在内存中复用字节与 ETag，
// 失败时清掉缓存以便下次请求重试。
function getOpenGraphImagePayload(): Promise<CachedPayload> {
  if (!cachedPayloadPromise) {
    cachedPayloadPromise = renderOpenGraphImage().catch((error) => {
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
          console.error("生成站点分享图失败", error);
          return new Response("opengraph image unavailable", { status: 500 });
        }
      },
    },
  },
});

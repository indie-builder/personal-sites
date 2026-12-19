import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import viteReact from "@vitejs/plugin-react";

import { SECURITY_HEADERS, STATIC_IMAGE_CACHE_CONTROL } from "./src/lib/security-headers.ts";

const SERVER_BINARY_ASSETS = [
  { src: path.resolve(import.meta.dirname, "data/curation.sqlite"), name: "curation.sqlite" },
  { src: path.resolve(import.meta.dirname, "data/ai-news.sqlite"), name: "ai-news.sqlite" },
  { src: path.resolve(import.meta.dirname, "assets/opengraph-image.png"), name: "opengraph-image.png" },
] as const;

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  server: {
    // 端口约定与迁移前一致：应用固定 3000，由根目录 dev:domain 通过 portless 暴露域名。
    port: 3000,
    host: "127.0.0.1",
  },
  plugins: [
    // tanstackStart 必须在 viteReact 之前；nitro 负责服务端打包与各部署目标适配。
    tanstackStart(),
    nitro({
      // 静态资源预压缩（gzip + brotli），本地 Node 预览与自托管部署可直接返回压缩资产。
      compressPublicAssets: { gzip: true, brotli: true },
      // 服务端启动时打开只读快照（来自 serverDir/data/ 或 cwd/data/）。
      plugins: [path.resolve(import.meta.dirname, "src/server/init-data.ts")],
      // 通过 Nitro module 追加 compiled 钩子（避免 options.hooks.compiled 覆盖 Vercel 等 preset 内置的 compiled 钩子），
      // 将白名单二进制快照直接复制到 serverDir/data/（兼容 .output/server 与 Vercel __server.func），
      // 运行时直接以只读文件开库，消除 71 MB base64 JS 模块的冷启动解析与内存峰值。
      modules: [
        (nitroInstance) => {
          nitroInstance.hooks.hook("compiled", () => {
            const serverDataDir = path.join(nitroInstance.options.output.serverDir, "data");
            mkdirSync(serverDataDir, { recursive: true });
            for (const asset of SERVER_BINARY_ASSETS) {
              copyFileSync(asset.src, path.join(serverDataDir, asset.name));
            }
            const prebuildsDir = path.join(
              nitroInstance.options.output.serverDir,
              "node_modules/better-sqlite3/prebuilds",
            );
            const targetBinary = `${process.platform}-${process.arch}.node`;
            if (existsSync(path.join(prebuildsDir, targetBinary))) {
              for (const entry of readdirSync(prebuildsDir)) {
                if (entry !== targetBinary) {
                  rmSync(path.join(prebuildsDir, entry), { force: true, recursive: true });
                }
              }
            }
          });
        },
      ],
      // 全站安全响应头与 /images 静态缓存（原 next.config headers()）。
      routeRules: {
        "/**": { headers: SECURITY_HEADERS },
        "/images/**": {
          headers: {
            "Cache-Control": STATIC_IMAGE_CACHE_CONTROL,
            "Cross-Origin-Resource-Policy": "same-origin",
          },
        },
      },
    }),
    // Tailwind v4 走原生 Vite 插件：PostCSS 方案在 SSR 环境会把 @import "tailwindcss" 解析成相对路径。
    tailwindcss(),
    viteReact(),
  ],
});

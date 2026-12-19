import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import path from "node:path";
import { defineConfig } from "vite";
import viteReact from "@vitejs/plugin-react";

import { SECURITY_HEADERS, STATIC_IMAGE_CACHE_CONTROL } from "./lib/security-headers.ts";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname),
    },
  },
  server: {
    // 端口约定与迁移前一致：应用固定 3000，由根目录 dev:domain 通过 portless 暴露域名。
    port: 3000,
    host: "127.0.0.1",
  },
  // resvg 带原生 .node 二进制，Vite dev 预打包会因非 UTF-8 报错；交由运行时直接加载。
  optimizeDeps: { exclude: ["@resvg/resvg-js"] },
  plugins: [
    // tanstackStart 必须在 viteReact 之前；nitro 负责服务端打包与各部署目标适配。
    tanstackStart(),
    nitro({
      // 函数冷启动预热内联数据（Vercel 无 cwd 数据，字节模式开库）。
      plugins: [path.resolve(import.meta.dirname, "server/init-data.ts")],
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

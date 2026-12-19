import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_SERVER_DATA_FILES = new Set(["curation.sqlite", "ai-news.sqlite", "opengraph-image.png"]);

function buildCandidateDataDirs(): string[] {
  const dirs = new Set<string>([path.join(process.cwd(), "data")]);
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 4; depth += 1) {
    dirs.add(path.join(current, "data"));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return [...dirs];
}

const candidateDataDirs = buildCandidateDataDirs();

/**
 * 解析随部署打包的只读公开数据文件路径：优先 cwd/data（dev / vitest / 本地预览），
 * 其次相对于服务端产物目录的 data/（Nitro .output/server/data 与 Vercel __nitro.func/data）。
 */
export function resolveLocalDataFile(name: string): string | null {
  if (!ALLOWED_SERVER_DATA_FILES.has(name)) return null;
  for (const dir of candidateDataDirs) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

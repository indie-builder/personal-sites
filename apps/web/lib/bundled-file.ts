import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_SERVER_DATA_FILES = new Set(["curation.sqlite", "ai-news.sqlite", "noto-sans-sc-og.ttf"]);

function buildCandidateDataDirs(): string[] {
  const dirs = new Set<string>([path.join(process.cwd(), "data")]);
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 3; depth += 1) {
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

type BundledData = { curation: Buffer; aiNews: Buffer; font: Buffer };

const globalStore = globalThis as typeof globalThis & { __siteBundledFont?: Buffer };

/**
 * 保留既有导出契约供调用方回退：原始二进制快照由构建钩子直拷到 serverDir/data/，
 * resolveLocalDataFile 会直接命中磁盘路径以只读方式开库，无需再加载 71 MB base64 模块。
 */
export async function loadBundledData(): Promise<BundledData | null> {
  return null;
}

/** 随服务端产物打包的 OG 字体字节（dev / vitest 未命中时返回 null，调用方落回 assets/fonts）。 */
export function bundledFont(): Buffer | null {
  if (globalStore.__siteBundledFont) return globalStore.__siteBundledFont;
  const fontFile = resolveLocalDataFile("noto-sans-sc-og.ttf");
  if (!fontFile) return null;
  globalStore.__siteBundledFont = readFileSync(fontFile);
  return globalStore.__siteBundledFont;
}

import { copyFileSync, mkdirSync, renameSync, statSync, utimesSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Only approved public snapshots enter the Web deployment. Never copy the data directory recursively.
//
// 产物写入 apps/web/data/：dev / vitest / 本地预览直接按路径只读开库；生产构建由
// Nitro hooks.compiled 将同名原始二进制快照与 OG 字体复制到 serverDir/data/，
// 避免把数十 MB SQLite 编进 base64 JS 模块拖慢冷启动与内存占用。
const dataDir = new URL("../data/", import.meta.url);
mkdirSync(dataDir, { recursive: true });

for (const name of ["curation.sqlite", "ai-news.sqlite"]) {
  const sourcePath = fileURLToPath(new URL(`../../../data/${name}`, import.meta.url));
  const targetPath = fileURLToPath(new URL(name, dataDir));
  const sourceStat = statSync(sourcePath);

  let upToDate = false;
  try {
    const targetStat = statSync(targetPath);
    upToDate = targetStat.size === sourceStat.size && Math.abs(targetStat.mtimeMs - sourceStat.mtimeMs) < 1;
  } catch {
    upToDate = false;
  }
  if (upToDate) continue;

  const temporary = `${targetPath}.${process.pid}.tmp`;
  copyFileSync(sourcePath, temporary);
  utimesSync(temporary, sourceStat.atime, sourceStat.mtime);
  renameSync(temporary, targetPath);
}

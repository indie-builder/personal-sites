import { definePlugin } from "nitro";

import { ensureAiNewsArchive } from "@/lib/ai-news-archive.server";
import { ensurePublicDatabase } from "@/lib/public-database";

// 服务启动时并行打开只读本地快照（serverDir/data/ 或 cwd/data/），请求期的同步 getter 立即可用。
export default definePlugin(async () => {
  await Promise.all([ensurePublicDatabase(), ensureAiNewsArchive()]);
});

import { attempt, OperationError } from "@site/effect";
import "@tanstack/react-start/server-only";

import { Effect } from "effect";

import { siteProfile } from "../../../../config/site-profile.mjs";
import { getCurationPage, getPromptsCurationPage } from "@/lib/curation";
import { getOpenSourceEntry, getOpenSourceListEntries } from "@/lib/open-source";
import { getOpenSourceCategoryLabel, getOpenSourceDimensionLabel } from "@/lib/open-source-types";
import { getPublicDatabase } from "@/lib/public-database";
import { SITE_NAME, SITE_URL } from "@/lib/site";

type LlmsCacheEntry = {
  compact?: string;
  full?: string;
};

const FULL_CURATION_LIMIT = 40;
const FULL_PROMPTS_LIMIT = 20;

const llmsTxtCaches = new WeakMap<object, LlmsCacheEntry>();

function normalizePageEffect<A>(
  operation: string,
  effect: Effect.Effect<A, Error | OperationError>,
): Effect.Effect<A, OperationError> {
  return Effect.mapError(effect, (cause) =>
    cause instanceof OperationError ? cause : new OperationError(operation, cause),
  );
}

function getCacheEntry(database: object): LlmsCacheEntry {
  let entry = llmsTxtCaches.get(database);
  if (!entry) {
    entry = {};
    llmsTxtCaches.set(database, entry);
  }
  return entry;
}

function singleLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function formatCompactLlmsTxt(
  openSourceEntries: ReadonlyArray<{ repository: string; slug: string; sourceSummary: string; status: string }>,
): string {
  const lines: string[] = [
    "# 陈远 · 小站",
    "",
    `> ${SITE_NAME}。持续记录 AI 工程实践、Agent 系统观察、精选提示词、设计收藏与开源项目拆解。`,
    "",
    ...siteProfile.paragraphs.flatMap((paragraph) => [paragraph, ""]),
    "## 栏目导航",
    "",
    `- [每日动态](${SITE_URL}/ai-news): 持续跟踪模型、产品、论文与 AI 行业动态。`,
    `- [每日关注](${SITE_URL}/curation): 来自 X 的人工精选工程观察与工具实践。`,
    `- [提示词](${SITE_URL}/prompts): 可复用、可拆解的工程与创作提示词档案。`,
    `- [设计收藏](${SITE_URL}/design): 精选界面、动效与交互设计案例。`,
    `- [抖音收藏](${SITE_URL}/douyin): 精选抖音内容摘录与笔记。`,
    `- [开源关注](${SITE_URL}/open-source): 长期跟踪的 Agent、上下文与 AI 开发开源项目。`,
    "",
    "## 机器可读入口",
    "",
    `- [完整索引 (llms-full.txt)](${SITE_URL}/llms-full.txt): 包含开源项目说明与最新策展、提示词条目摘要。`,
    `- [RSS 订阅](${SITE_URL}/feed.xml): RSS 2.0 聚合订阅。`,
    `- [JSON Feed](${SITE_URL}/feed.json): JSON Feed 1.1 聚合订阅。`,
    `- [站点地图](${SITE_URL}/sitemap.xml): XML Sitemap。`,
    `- [全站搜索 API](${SITE_URL}/api/search): 支持 \`q\`、\`scope\`、\`limit\` 查询参数的全站检索接口。`,
    `- [归档年鉴 API](${SITE_URL}/api/atlas): 按月与标签汇总的归档统计 JSON。`,
    `- [Markdown 导出 API](${SITE_URL}/api/markdown): 支持 \`type=curation|open-source|ai-news\` 与 \`id\` 参数，返回带 YAML frontmatter 的单篇 Markdown。`,
    `- [MCP 服务](${SITE_URL}/api/mcp): Model Context Protocol 只读检索入口。`,
    "",
    "## 开源关注",
    "",
    ...openSourceEntries.map(
      (entry) =>
        `- [${entry.repository}](${SITE_URL}/open-source/${encodeURIComponent(entry.slug)}): ${singleLine(entry.sourceSummary)}（${entry.status}）`,
    ),
  ];

  return `${lines.join("\n").trimEnd()}\n`;
}

export function getLlmsTxt(): Effect.Effect<string, OperationError> {
  return Effect.gen(function* () {
    const database = yield* attempt("llms-txt.database", getPublicDatabase);
    const cache = database.readonly ? getCacheEntry(database) : null;
    if (cache?.compact) return cache.compact;

    const openSourceEntries = yield* getOpenSourceListEntries();
    const text = formatCompactLlmsTxt(openSourceEntries);
    if (cache) cache.compact = text;
    return text;
  });
}

export function getLlmsFullTxt(): Effect.Effect<string, OperationError> {
  return Effect.gen(function* () {
    const database = yield* attempt("llms-txt.database", getPublicDatabase);
    const cache = database.readonly ? getCacheEntry(database) : null;
    if (cache?.full) return cache.full;

    const [compact, openSourceList, curationPage, promptsPage] = yield* Effect.all([
      getLlmsTxt(),
      getOpenSourceListEntries(),
      normalizePageEffect("llms-txt.curation", getCurationPage(0, FULL_CURATION_LIMIT)),
      normalizePageEffect("llms-txt.prompts", getPromptsCurationPage(0, FULL_PROMPTS_LIMIT)),
    ]);

    const openSourceDetails = yield* Effect.forEach(openSourceList, (entry) => getOpenSourceEntry(entry.slug));

    const lines: string[] = [compact.trimEnd(), "", "## 开源关注详注", ""];

    for (const entry of openSourceDetails) {
      if (!entry) continue;
      const encodedSlug = encodeURIComponent(entry.slug);
      const dimensions = entry.dimensions.map(getOpenSourceDimensionLabel).join("、");
      lines.push(
        `### ${entry.repository}`,
        "",
        `- 页面：${SITE_URL}/open-source/${encodedSlug}`,
        `- 仓库：${entry.repositoryUrl}`,
        `- 分类：${getOpenSourceCategoryLabel(entry.category)}`,
        `- 类型：${entry.type}`,
        `- 状态：${entry.status}`,
        ...(dimensions ? [`- 维度：${dimensions}`] : []),
        `- Markdown 导出：${SITE_URL}/api/markdown?type=open-source&id=${encodedSlug}`,
        "",
        entry.sourceSummary.trim(),
        "",
        `个人笔记：${entry.personalNote.trim()}`,
        "",
        `核验依据（${entry.evidence.checkedAt}）：${entry.evidence.label} — ${entry.evidence.note.trim()} (${entry.evidence.url})`,
        "",
      );
    }

    lines.push(`## 最新每日关注（${curationPage.items.length} 条）`, "");
    for (const item of curationPage.items) {
      const encodedId = encodeURIComponent(item.id);
      const date = item.publishedAt ?? item.collectedAt ?? "未知";
      lines.push(
        `### ${singleLine(item.title)}`,
        "",
        `- 链接：${SITE_URL}/curation/${encodedId}`,
        `- 日期：${date}`,
        ...(item.tags.length > 0 ? [`- 标签：${item.tags.join("、")}`] : []),
        `- 摘要：${singleLine(item.summary)}`,
        "",
      );
    }

    lines.push(`## 最新提示词（${promptsPage.items.length} 条）`, "");
    for (const item of promptsPage.items) {
      const encodedId = encodeURIComponent(item.id);
      lines.push(
        `### ${singleLine(item.title)}`,
        "",
        `- 链接：${SITE_URL}/prompts/${encodedId}`,
        `- 摘要：${singleLine(item.summary)}`,
        "",
      );
    }

    const text = `${lines.join("\n").trimEnd()}\n`;
    if (cache) cache.full = text;
    return text;
  });
}

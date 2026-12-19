import { attempt, type OperationError } from "@site/effect";
import { readArchivedItem } from "@site/public-data/ai-news/archive.mjs";
import "@tanstack/react-start/server-only";

import { Effect, Schema } from "effect";

import { getAiNewsItem } from "@/lib/ai-news";
import { getAiNewsArchive } from "@/lib/ai-news-archive.server";
import { aiNewsItemContentSchema } from "@/lib/ai-news-schema";
import { getAiNewsCategoryLabel, type AiNewsItem } from "@/lib/ai-news-types";
import { findCurationItem } from "@/lib/curation";
import type { CurationItem } from "@/lib/curation-types";
import { getOpenSourceEntry } from "@/lib/open-source";
import {
  getOpenSourceCategoryLabel,
  getOpenSourceDimensionLabel,
  type OpenSourceEntry,
} from "@/lib/open-source-types";
import { SAFE_ID_PATTERN } from "@/lib/page-cache";
import { SITE_URL } from "@/lib/site";

export type MarkdownEntryType = "curation" | "open-source" | "ai-news";

type EntryMarkdownResult = {
  filename: string;
  markdown: string;
};

const aiNewsArchiveItemSchema = Schema.Struct({
  ...aiNewsItemContentSchema.fields,
  selected: Schema.Boolean,
});
const decodeAiNewsArchiveItem = Schema.decodeUnknownSync(aiNewsArchiveItemSchema);

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function buildFrontmatter(fields: {
  id: string;
  publishedAt?: string | null;
  sourceUrl?: string | null;
  tags?: ReadonlyArray<string>;
  title: string;
  type: MarkdownEntryType;
  url: string;
}): string {
  const lines = [
    "---",
    `title: ${yamlString(fields.title)}`,
    `type: ${yamlString(fields.type)}`,
    `id: ${yamlString(fields.id)}`,
    `url: ${yamlString(fields.url)}`,
  ];
  if (fields.sourceUrl) lines.push(`sourceUrl: ${yamlString(fields.sourceUrl)}`);
  if (fields.publishedAt) lines.push(`publishedAt: ${yamlString(fields.publishedAt)}`);
  if (fields.tags && fields.tags.length > 0) {
    lines.push(`tags: [${fields.tags.map(yamlString).join(", ")}]`);
  }
  lines.push("---");
  return lines.join("\n");
}

function blockquote(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
}

function formatCurationMarkdown(item: CurationItem): EntryMarkdownResult {
  const url = `${SITE_URL}/curation/${encodeURIComponent(item.id)}`;
  const publishedAt = item.publishedAt ?? item.collectedAt;
  const metaParts = [
    `作者：${item.author.name} (@${item.author.handle})`,
    `来源：${item.source.label}`,
    ...(publishedAt ? [`日期：${publishedAt}`] : []),
    ...(item.tags.length > 0 ? [`标签：${item.tags.join("、")}`] : []),
  ];

  const sections: string[] = [
    buildFrontmatter({
      id: item.id,
      publishedAt,
      sourceUrl: item.source.url,
      tags: item.tags,
      title: item.title,
      type: "curation",
      url,
    }),
    "",
    `# ${item.title}`,
    "",
    metaParts.join(" · "),
    "",
    "## 摘要",
    "",
    item.summary.trim(),
    "",
    "## 原文摘录",
    "",
    blockquote(item.text.trim()),
  ];

  if (item.quoteContext) {
    sections.push(
      "",
      "## 引用原文",
      "",
      `${item.quoteContext.authorName} (@${item.quoteContext.author})：`,
      "",
      blockquote(item.quoteContext.text.trim()),
    );
  }

  if (item.prompt?.translation) {
    sections.push("", "## 提示词译文", "", item.prompt.translation.trim());
  }

  if (item.prompt?.quoteTranslation) {
    sections.push("", "## 引用译文", "", item.prompt.quoteTranslation.trim());
  }

  sections.push("", "## 分析", "", item.analysis.trim());

  if (item.prompt?.replies.length) {
    sections.push("", "## 补充回复");
    for (const reply of item.prompt.replies) {
      sections.push("", `### ${reply.author.name} (@${reply.author.handle})`, "", blockquote(reply.text.trim()));
      if (reply.translation) sections.push("", reply.translation.trim());
      sections.push("", `说明：${reply.reason.trim()}`, "", `[查看原回复](${reply.url})`);
    }
  }

  if (item.links.length > 0) {
    sections.push("", "## 相关链接", "");
    for (const link of item.links) {
      sections.push(`- [${link.type}](${link.url})`);
    }
  }

  sections.push("", "## 原文链接", "", `- [${item.source.label}](${item.source.url})`);

  return {
    filename: `curation-${item.id}.md`,
    markdown: `${sections.join("\n").trimEnd()}\n`,
  };
}

function formatOpenSourceMarkdown(entry: OpenSourceEntry): EntryMarkdownResult {
  const url = `${SITE_URL}/open-source/${encodeURIComponent(entry.slug)}`;
  const categoryLabel = getOpenSourceCategoryLabel(entry.category);
  const dimensionLabels = entry.dimensions.map(getOpenSourceDimensionLabel);
  const tags = [categoryLabel, ...dimensionLabels];
  const metaParts = [
    `分类：${categoryLabel}`,
    `类型：${entry.type}`,
    `状态：${entry.status}`,
    ...(dimensionLabels.length > 0 ? [`维度：${dimensionLabels.join("、")}`] : []),
  ];

  const sections: string[] = [
    buildFrontmatter({
      id: entry.slug,
      publishedAt: entry.evidence.checkedAt,
      sourceUrl: entry.repositoryUrl,
      tags,
      title: entry.repository,
      type: "open-source",
      url,
    }),
    "",
    `# ${entry.repository}`,
    "",
    metaParts.join(" · "),
    "",
    "## 项目简介",
    "",
    entry.sourceSummary.trim(),
    "",
    "## 个人笔记",
    "",
    entry.personalNote.trim(),
    "",
    "## 核验依据",
    "",
    `- 核验时间：${entry.evidence.checkedAt}`,
    `- 依据：${entry.evidence.label}（${entry.evidence.note.trim()}）`,
    `- 链接：[${entry.evidence.url}](${entry.evidence.url})`,
    `- 仓库：[${entry.repositoryUrl}](${entry.repositoryUrl})`,
  ];

  const parsedMarkdown = entry.parsedMarkdown?.trim();
  if (parsedMarkdown) {
    sections.push("", "## 文档内容", "", parsedMarkdown);
  }

  return {
    filename: `open-source-${entry.slug}.md`,
    markdown: `${sections.join("\n").trimEnd()}\n`,
  };
}

function formatAiNewsMarkdown(item: AiNewsItem): EntryMarkdownResult {
  const url = `${SITE_URL}/ai-news/${encodeURIComponent(item.id)}`;
  const categoryLabel = getAiNewsCategoryLabel(item.category);
  const tags = categoryLabel ? [categoryLabel] : [];
  const metaParts = [
    ...(categoryLabel ? [`分类：${categoryLabel}`] : []),
    ...(item.sourceName ? [`来源：${item.sourceName}`] : []),
    ...(item.publishedAt ? [`日期：${item.publishedAt}`] : []),
    ...(item.score !== null ? [`评分：${item.score}`] : []),
  ];

  const sections: string[] = [
    buildFrontmatter({
      id: item.id,
      publishedAt: item.publishedAt,
      sourceUrl: item.url,
      tags,
      title: item.title,
      type: "ai-news",
      url,
    }),
    "",
    `# ${item.title}`,
    "",
    ...(metaParts.length > 0 ? [metaParts.join(" · "), ""] : []),
    "## 摘要",
    "",
    item.summary.trim(),
  ];

  if (item.reason.trim()) {
    sections.push("", "## 推荐理由", "", item.reason.trim());
  }

  sections.push("", "## 原文链接", "", `- [${item.sourceName || "查看原文"}](${item.url})`);

  return {
    filename: `ai-news-${item.id}.md`,
    markdown: `${sections.join("\n").trimEnd()}\n`,
  };
}

function hasSupabasePublicEnv(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY);
}

function loadAiNewsItem(id: string): Effect.Effect<AiNewsItem | null, Error | OperationError> {
  if (hasSupabasePublicEnv()) {
    return getAiNewsItem(id);
  }
  return attempt("entry-markdown.ai-news-archive", () => {
    const raw = readArchivedItem(getAiNewsArchive(), id);
    return raw ? decodeAiNewsArchiveItem(raw) : null;
  });
}

export function getEntryMarkdown(input: {
  type: MarkdownEntryType;
  id: string;
}): Effect.Effect<EntryMarkdownResult | null, Error | OperationError> {
  if (!SAFE_ID_PATTERN.test(input.id)) {
    return Effect.succeed(null);
  }

  switch (input.type) {
    case "curation":
      return findCurationItem(input.id).pipe(
        Effect.map((item) => (item ? formatCurationMarkdown(item) : null)),
      );
    case "open-source":
      return getOpenSourceEntry(input.id).pipe(
        Effect.map((entry) => (entry ? formatOpenSourceMarkdown(entry) : null)),
      );
    case "ai-news":
      return loadAiNewsItem(input.id).pipe(
        Effect.map((item) => (item ? formatAiNewsMarkdown(item) : null)),
      );
    default: {
      const _exhaustive: never = input.type;
      return Effect.fail(new Error(`未知条目类型：${String(_exhaustive)}`));
    }
  }
}

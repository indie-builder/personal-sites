// @vitest-environment node
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { searchAskDocuments } from "@/lib/ask-search.server";
import { searchLocalAskDocuments } from "@/lib/curation-search.server";
import type { AskDocumentScope } from "@/lib/ask-types";

type EvalCase = {
  expectedId: RegExp;
  label: string;
  query: string;
  scope: Exclude<AskDocumentScope, "ai-news">;
};

const EVAL_CASES: EvalCase[] = [
  // profile
  { expectedId: /^profile:about$/u, label: "profile Chinese exact experience", query: "十余年项目开发经验", scope: "profile" },
  { expectedId: /^profile:about$/u, label: "profile colloquial partial match", query: "个人 工程 经历", scope: "profile" },
  { expectedId: /^profile:about$/u, label: "profile English stack", query: "Java Python TypeScript", scope: "profile" },
  { expectedId: /^profile:about$/u, label: "profile mixed stack query", query: "Java Python 全栈经验", scope: "profile" },

  // open-source
  { expectedId: /^open-source:herdr:/u, label: "open-source herdr exact", query: "herdr", scope: "open-source" },
  { expectedId: /^open-source:qmd:/u, label: "open-source qmd exact", query: "qmd", scope: "open-source" },
  { expectedId: /^open-source:pdf-inspector:/u, label: "open-source pdf exact", query: "pdf", scope: "open-source" },
  {
    expectedId: /^open-source:microsoft-skill-recorder:/u,
    label: "open-source mixed desktop skill query",
    query: "桌面 操作 生成 Skill",
    scope: "open-source",
  },
  {
    expectedId: /^open-source:agentos:/u,
    label: "open-source Chinese agent runtime query",
    query: "多 Agent 运行时 沙箱",
    scope: "open-source",
  },
  {
    expectedId: /^open-source:pdf-inspector:/u,
    label: "open-source English OCR markdown query",
    query: "Rust PDF OCR Markdown",
    scope: "open-source",
  },

  // daily
  {
    expectedId: /^daily:(?:2085224563009532270|2111028170808005070|2085951473981268182)$/u,
    label: "daily multi-agent long-running orchestration",
    query: "多 Agent 编排 长期运行",
    scope: "daily",
  },
  {
    expectedId: /^daily:2113307286873550936$/u,
    label: "daily SQLite concurrent writes",
    query: "SQLite 并发 写入",
    scope: "daily",
  },
  {
    expectedId: /^daily:2093368761877504038$/u,
    label: "daily OpenMontage video studio",
    query: "OpenMontage 视频制片厂",
    scope: "daily",
  },
  {
    expectedId: /^daily:209(?:3370341418582346|2929366590112088|0966813563654608|0942603365953778)$/u,
    label: "daily Skill Doctor history",
    query: "Skill Doctor 历史对话",
    scope: "daily",
  },
  {
    expectedId: /^daily:2093256524521201666$/u,
    label: "daily local HTTPS domain",
    query: "本地 HTTPS 域名",
    scope: "daily",
  },
  {
    expectedId: /^daily:(?:2109514246853677192|2113076895910908377|2076282105563373702)$/u,
    label: "daily React motion UI libraries",
    query: "React 动效 组件库 UI",
    scope: "daily",
  },
  {
    expectedId: /^daily:(?:2113155161313202354|2103586663393853636|2074511787073106194)$/u,
    label: "daily Agent workflow prompt optimization",
    query: "Agent 工作流 提示词 优化",
    scope: "daily",
  },
  {
    expectedId: /^daily:2109637258890600775$/u,
    label: "daily TanStack Start serverless",
    query: "TanStack Start 无服务器",
    scope: "daily",
  },
  {
    expectedId: /^daily:2113155161313202354$/u,
    label: "daily AGENTS.md dead code cleanup",
    query: "AGENTS.md 死代码 清理",
    scope: "daily",
  },
  {
    expectedId: /^daily:2107939129736700335$/u,
    label: "daily Claude Code layered orchestration",
    query: "Claude Code 分层 编排",
    scope: "daily",
  },
];

describe("searchLocalAskDocuments offline eval suite", () => {
  it.each(EVAL_CASES)("$label ($scope: $query)", ({ expectedId, query, scope }) => {
    const results = searchLocalAskDocuments(query, scope);
    expect(
      results.slice(0, 3).some(({ id }) => expectedId.test(id)),
      `top 3: ${results
        .slice(0, 3)
        .map(({ id, title }) => `${id} (${title})`)
        .join(", ")}`,
    ).toBe(true);
    expect(new Set(results.map(({ id }) => id)).size).toBe(results.length);
  });

  it("returns empty arrays for blank or whitespace queries", () => {
    expect(searchLocalAskDocuments("", "daily")).toEqual([]);
    expect(searchLocalAskDocuments("   \t\n  ", "open-source")).toEqual([]);
    expect(searchLocalAskDocuments("  ", "profile")).toEqual([]);
  });

  it("rejects nonsense and low-coverage noise queries", () => {
    expect(searchLocalAskDocuments("zxxyqwnm", "daily")).toEqual([]);
    expect(searchLocalAskDocuments("zxxyqwnm Agent", "daily")).toEqual([]);
    expect(searchLocalAskDocuments("量子纠缠 烘焙 食谱", "daily")).toEqual([]);
    expect(searchLocalAskDocuments("量子纠缠 烘焙 食谱", "profile")).toEqual([]);
    expect(searchLocalAskDocuments("量子纠缠 烘焙", "open-source")).toEqual([]);
  });

  it("forwards custom limit past the default of 6 in both local and ask search", async () => {
    const localResults = searchLocalAskDocuments("Agent", "daily", 10);
    expect(localResults).toHaveLength(10);

    const askResults = await Effect.runPromise(searchAskDocuments("Agent", "daily", 10));
    expect(askResults).toHaveLength(10);
    expect(new Set(askResults.map(({ id }) => id)).size).toBe(10);
  });

  it("appends non-duplicate IDF candidates when exact matches are fewer than limit", () => {
    const results = searchLocalAskDocuments("OpenMontage 视频制片厂", "daily", 6);
    expect(results[0]?.id).toBe("daily:2093368761877504038");
    expect(results.length).toBeGreaterThan(1);
    expect(results.length).toBeLessThanOrEqual(6);
    expect(new Set(results.map(({ id }) => id)).size).toBe(results.length);
  });
});

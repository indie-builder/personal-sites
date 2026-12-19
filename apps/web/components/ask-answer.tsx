"use client";

// 随 Ask 面板的懒加载 chunk 一起下发，避免首屏全局 CSS 多背约 34KB(gzip)。
import "@openuidev/react-ui/components.css";
// 公式样式与 overrides 固定的 KaTeX renderer 同版，随 Ask 一起懒加载。
import "katex/dist/katex.min.css";

import {
  createLibrary,
  Renderer,
  type ActionEvent,
  type ComponentGroup,
  type OpenUIError,
  type ParseResult,
} from "@openuidev/react-lang";
import { ThemeProvider, safeOpenUrl, type Theme } from "@openuidev/react-ui";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";

import { memo, useCallback, useState } from "react";

import type { AskSource } from "@/lib/ask-types";

const ALLOWED_COMPONENT_GROUPS: ComponentGroup[] = [
  {
    name: "Layout",
    components: ["Stack", "Tabs", "TabItem", "Accordion", "AccordionItem", "Steps", "StepsItem", "Separator"],
  },
  {
    name: "Content",
    components: ["Card", "CardHeader", "TextContent", "MarkDownRenderer", "Callout", "TextCallout", "CodeBlock", "InlineHeader"],
  },
  {
    name: "Tables",
    components: ["Table", "Col"],
  },
  {
    name: "Buttons",
    components: ["Button", "Buttons", "IconButton"],
  },
  {
    name: "Data Display",
    components: ["TagBlock", "Tag", "Icon", "EntityList"],
  },
];

// 只注册只读展示与追问组件，屏蔽表单、输入框、弹窗、可编辑表格与任意外部图片/背景图组件。
export const askOpenuiLibrary = createLibrary({
  root: "Stack",
  componentGroups: ALLOWED_COMPONENT_GROUPS,
  components: ALLOWED_COMPONENT_GROUPS.flatMap((group) =>
    group.components.map((name) => {
      const component = openuiLibrary.components[name];
      if (!component) throw new Error(`Missing allowed OpenUI component: ${name}`);
      return component;
    }),
  ),
});

const theme: Theme = {
  fontBody: "var(--font-sans)",
  fontHeading: "var(--font-sans)",
  fontLabel: "var(--font-sans)",
  textBodyDefault: "400 13px/1.65 var(--font-sans)",
  textBodySm: "400 13px/1.65 var(--font-sans)",
  textHeadingSm: "610 14px/1.45 var(--font-sans)",
  textHeadingMd: "610 14px/1.45 var(--font-sans)",
};

function parseUrl(input: string, base?: string): URL | null {
  return URL.canParse(input, base) ? new URL(input, base) : null;
}

/**
 * 仅允许打开同源链接、站内相对路径（以单斜杠开头）或与本条回答引用来源域名匹配的 https 链接。
 */
export function resolveAllowedAskUrl(
  rawUrl: string,
  sources: readonly Pick<AskSource, "sourceUrl">[] = [],
  origin = typeof window === "undefined" ? "" : window.location.origin,
): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || !origin) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    const parsed = parseUrl(trimmed, origin);
    if (!parsed || parsed.origin !== origin || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      return null;
    }
    return parsed.href;
  }

  const parsed = parseUrl(trimmed);
  if (!parsed || parsed.username || parsed.password) return null;
  if (parsed.origin === origin && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
    return parsed.href;
  }
  if (parsed.protocol !== "https:") return null;

  const allowedHosts = new Set<string>();
  for (const source of sources) {
    const sourceParsed = parseUrl(source.sourceUrl, origin);
    if (sourceParsed && sourceParsed.protocol === "https:" && !sourceParsed.username && !sourceParsed.password) {
      allowedHosts.add(sourceParsed.hostname.toLowerCase());
    }
  }
  return allowedHosts.has(parsed.hostname.toLowerCase()) ? parsed.href : null;
}

export const AskAnswer = memo(function AskAnswer({
  source,
  sources,
  isStreaming,
  onContinue,
}: {
  source: string;
  sources?: readonly Pick<AskSource, "sourceUrl">[];
  isStreaming: boolean;
  onContinue?: (question: string) => void;
}) {
  const [invalid, setInvalid] = useState(false);
  const [hasRoot, setHasRoot] = useState(true);
  const onError = useCallback((errors: OpenUIError[]) => setInvalid(errors.length > 0), []);
  const onParseResult = useCallback((result: ParseResult | null) => setHasRoot(Boolean(result?.root)), []);
  const onAction = (event: ActionEvent) => {
    if (isStreaming) return;
    if (event.type === "open_url" && typeof event.params.url === "string") {
      const allowedUrl = resolveAllowedAskUrl(event.params.url, sources);
      if (allowedUrl) safeOpenUrl(allowedUrl);
    }
    if (event.type === "continue_conversation") {
      const question = event.humanFriendlyMessage.trim();
      if (question.length >= 2 && question.length <= 1_000) onContinue?.(question);
    }
  };

  return (
    <div className="ask-openui">
      <ThemeProvider cssSelector=".ask-openui" lightTheme={theme} mode="light">
        <Renderer
          isStreaming={isStreaming}
          library={askOpenuiLibrary}
          onAction={onAction}
          onError={onError}
          onParseResult={onParseResult}
          publishObservability={false}
          response={source}
        />
      </ThemeProvider>
      {!isStreaming && (invalid || !hasRoot) ? <p role="alert">回答未能完整显示，请重新提问。</p> : null}
    </div>
  );
});

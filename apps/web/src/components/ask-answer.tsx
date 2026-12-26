"use client";

// 随 Ask 面板的懒加载 chunk 一起下发，只引入 askOpenuiLibrary 实际使用的样式表，
// 替代约 363KB 的全量 components.css；KaTeX 样式随 katex JS 按需加载。
import "@openuidev/react-ui/defaults.css";
import "@openuidev/react-ui/styles/shared.css";
import "@openuidev/react-ui/styles/accordion.css";
import "@openuidev/react-ui/styles/button.css";
import "@openuidev/react-ui/styles/buttons.css";
import "@openuidev/react-ui/styles/callout.css";
import "@openuidev/react-ui/styles/card.css";
import "@openuidev/react-ui/styles/cardHeader.css";
import "@openuidev/react-ui/styles/codeBlock.css";
import "@openuidev/react-ui/styles/entityList.css";
import "@openuidev/react-ui/styles/iconButton.css";
import "@openuidev/react-ui/styles/inlineHeader.css";
import "@openuidev/react-ui/styles/markDownRenderer.css";
import "@openuidev/react-ui/styles/separator.css";
import "@openuidev/react-ui/styles/steps.css";
import "@openuidev/react-ui/styles/table.css";
import "@openuidev/react-ui/styles/tabs.css";
import "@openuidev/react-ui/styles/tag.css";
import "@openuidev/react-ui/styles/tagBlock.css";
import "@openuidev/react-ui/styles/textCallout.css";
import "@openuidev/react-ui/styles/textContent.css";

import {
  Renderer,
  type ActionEvent,
  type Library,
  type OpenUIError,
  type ParseResult,
} from "@openuidev/react-lang";
import { memo, useCallback, useState, type CSSProperties } from "react";

import {
  AccordionComponent,
  CalloutComponent,
  CardComponent,
  CardHeaderComponent,
  CodeBlockComponent,
  InlineHeaderComponent,
  MarkDownRendererComponent,
  SeparatorComponent,
  StackComponent,
  StepsComponent,
  TabsComponent,
  TextCalloutComponent,
  TextContentComponent,
} from "@/components/ask-openui-content";
import {
  ButtonComponent,
  ButtonsComponent,
  EntityListComponent,
  IconButtonComponent,
  IconComponent,
  NullComponent,
  TableComponent,
  TagBlockComponent,
  TagComponent,
} from "@/components/ask-openui-data";
import { ALLOWED_COMPONENT_GROUPS, ASK_OPENUI_JSON_SCHEMA } from "@/components/ask-openui-schema";
import type { AskSource } from "@/lib/ask-types";

const ASK_OPENUI_THEME_STYLE = {
  "--openui-font-body": "var(--font-sans)",
  "--openui-font-heading": "var(--font-sans)",
  "--openui-font-label": "var(--font-sans)",
  "--openui-font-mono": 'var(--font-mono, "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)',
  "--openui-text-body-default": "400 13px/1.68 var(--font-sans)",
  "--openui-text-body-sm": "400 13px/1.68 var(--font-sans)",
  "--openui-text-heading-sm": "620 14px/1.45 var(--font-sans)",
  "--openui-text-heading-md": "640 14px/1.45 var(--font-sans)",
} as CSSProperties;

function makeComponentEntry(name: string, component: unknown) {
  return { name, props: {}, description: "", ref: {}, component };
}

// 只注册只读展示与追问组件，屏蔽表单、输入框、弹窗、可编辑表格与任意外部图片/背景图组件。
export const askOpenuiLibrary = {
  id: "ask-openui-library",
  __libraryId: "ask-openui-library",
  root: "Stack",
  componentGroups: ALLOWED_COMPONENT_GROUPS,
  components: {
    Stack: makeComponentEntry("Stack", StackComponent),
    Tabs: makeComponentEntry("Tabs", TabsComponent),
    TabItem: makeComponentEntry("TabItem", NullComponent),
    Accordion: makeComponentEntry("Accordion", AccordionComponent),
    AccordionItem: makeComponentEntry("AccordionItem", NullComponent),
    Steps: makeComponentEntry("Steps", StepsComponent),
    StepsItem: makeComponentEntry("StepsItem", NullComponent),
    Separator: makeComponentEntry("Separator", SeparatorComponent),
    Card: makeComponentEntry("Card", CardComponent),
    CardHeader: makeComponentEntry("CardHeader", CardHeaderComponent),
    TextContent: makeComponentEntry("TextContent", TextContentComponent),
    MarkDownRenderer: makeComponentEntry("MarkDownRenderer", MarkDownRendererComponent),
    Callout: makeComponentEntry("Callout", CalloutComponent),
    TextCallout: makeComponentEntry("TextCallout", TextCalloutComponent),
    CodeBlock: makeComponentEntry("CodeBlock", CodeBlockComponent),
    InlineHeader: makeComponentEntry("InlineHeader", InlineHeaderComponent),
    Table: makeComponentEntry("Table", TableComponent),
    Col: makeComponentEntry("Col", NullComponent),
    Button: makeComponentEntry("Button", ButtonComponent),
    Buttons: makeComponentEntry("Buttons", ButtonsComponent),
    IconButton: makeComponentEntry("IconButton", IconButtonComponent),
    TagBlock: makeComponentEntry("TagBlock", TagBlockComponent),
    Tag: makeComponentEntry("Tag", TagComponent),
    Icon: makeComponentEntry("Icon", IconComponent),
    EntityList: makeComponentEntry("EntityList", EntityListComponent),
  },
  toJSONSchema: () => ASK_OPENUI_JSON_SCHEMA,
  prompt: () => "",
  toSpec: () => ({ root: "Stack", components: {}, componentGroups: ALLOWED_COMPONENT_GROUPS }),
} as unknown as Library;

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
      if (allowedUrl) window.open(allowedUrl, "_blank", "noopener,noreferrer");
    }
    if (event.type === "continue_conversation") {
      const question = event.humanFriendlyMessage.trim();
      if (question.length >= 2 && question.length <= 1_000) onContinue?.(question);
    }
  };

  return (
    <div className="ask-openui" style={ASK_OPENUI_THEME_STYLE}>
      <Renderer
        isStreaming={isStreaming}
        library={askOpenuiLibrary}
        onAction={onAction}
        onError={onError}
        onParseResult={onParseResult}
        publishObservability={false}
        response={source}
      />
      {!isStreaming && (invalid || !hasRoot) ? <p role="alert">回答未能完整显示，请重新提问。</p> : null}
    </div>
  );
});

"use client";
/* eslint-disable shadcn/no-unknown-classes -- 复用 @openuidev/react-ui/components.css 提供的 openui-* 样式类，非 Tailwind 工具类 */

import clsx from "clsx";
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Box,
  BriefcaseBusiness,
  Building,
  Calendar,
  Check,
  CheckCheck,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Clock,
  Cloud,
  Code,
  Code2,
  Compass,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  FileText,
  Folder,
  GitBranch,
  Globe,
  House,
  Info,
  Layers,
  Layout,
  Leaf,
  Lightbulb,
  Link2,
  Mail,
  MapPin,
  MessageSquare,
  Palette,
  Rocket,
  Search,
  Share2,
  Shield,
  Sparkles,
  Star,
  Sun,
  Tag as TagIcon,
  Terminal,
  TrendingUp,
  Type,
  User,
  Users,
  Wifi,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// 静态图标表：只允许显式列出的只读图标，避免引入 @openuidev/react-ui 的全量桶与
// lucide-react/dynamicIconImports（会为 1,690+ 图标各自拆出独立 chunk，并一并拉入
// 未使用的 Charts/D3/DatePicker/Forms/Calendar/AgentInterface/full Prism）。
const STATIC_ICONS: Record<string, LucideIcon> = {
  "alert-circle": CircleAlert,
  "arrow-right": ArrowRight,
  "arrow-up-right": ArrowUpRight,
  bell: Bell,
  "book-open": BookOpen,
  box: Box,
  briefcase: BriefcaseBusiness,
  building: Building,
  calendar: Calendar,
  check: Check,
  "circle-alert": CircleAlert,
  "circle-check": CircleCheck,
  "circle-dot": CircleDot,
  clock: Clock,
  cloud: Cloud,
  code: Code,
  "code-2": Code2,
  compass: Compass,
  cpu: Cpu,
  database: Database,
  "external-link": ExternalLink,
  file: FileText,
  "file-text": FileText,
  folder: Folder,
  "git-branch": GitBranch,
  globe: Globe,
  home: House,
  house: House,
  info: Info,
  layers: Layers,
  layout: Layout,
  leaf: Leaf,
  lightbulb: Lightbulb,
  link: Link2,
  "link-2": Link2,
  mail: Mail,
  "map-pin": MapPin,
  "message-square": MessageSquare,
  palette: Palette,
  rocket: Rocket,
  search: Search,
  "share-2": Share2,
  shield: Shield,
  sparkles: Sparkles,
  star: Star,
  sun: Sun,
  tag: TagIcon,
  terminal: Terminal,
  "trending-up": TrendingUp,
  type: Type,
  user: User,
  users: Users,
  wifi: Wifi,
  wrench: Wrench,
  x: X,
  zap: Zap,
};

const ICON_CATEGORY_FALLBACKS: Record<string, string> = {
  account: "user",
  arrows: "arrow-right",
  brands: "box",
  buildings: "building",
  charts: "trending-up",
  communication: "message-square",
  connectivity: "wifi",
  design: "palette",
  development: "code",
  files: "file-text",
  home: "house",
  layout: "layout",
  mail: "mail",
  navigation: "map-pin",
  notifications: "bell",
  people: "users",
  seasons: "sun",
  security: "shield",
  social: "share-2",
  sustainability: "leaf",
  text: "type",
  time: "clock",
  tools: "wrench",
  weather: "cloud",
};

export function StaticOpenUIIcon({ name, category }: { name?: string; category?: string }) {
  const normalizedName = name?.trim().toLowerCase() ?? "";
  const fallbackKey = ICON_CATEGORY_FALLBACKS[category?.trim().toLowerCase() ?? ""] ?? "circle-dot";
  const IconComponent = STATIC_ICONS[normalizedName] ?? STATIC_ICONS[fallbackKey] ?? CircleDot;
  return <IconComponent aria-hidden="true" size={16} />;
}

export type ElementWithProps<P> = { props: P };

export type FlexProps = {
  direction?: "row" | "column";
  gap?: "none" | "xs" | "s" | "m" | "l" | "xl" | "2xl";
  align?: "start" | "center" | "end" | "stretch" | "baseline";
  justify?: "start" | "center" | "end" | "between" | "around" | "evenly";
  wrap?: boolean;
};

export type IconProps = { name?: string; category?: string };

export const GAP_MAP: Record<string, string> = {
  none: "0",
  xs: "var(--openui-space-xs)",
  s: "var(--openui-space-s)",
  m: "var(--openui-space-m)",
  l: "var(--openui-space-l)",
  xl: "var(--openui-space-xl)",
  "2xl": "var(--openui-space-2xl)",
};

export const ALIGN_MAP: Record<string, CSSProperties["alignItems"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  stretch: "stretch",
  baseline: "baseline",
};

export const JUSTIFY_MAP: Record<string, CSSProperties["justifyContent"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  between: "space-between",
  around: "space-around",
  evenly: "space-evenly",
};

export const BODY_SIZE_VARS: Record<string, string> = {
  small: "--openui-text-body-sm",
  default: "--openui-text-body-default",
  large: "--openui-text-body-lg",
  "small-heavy": "--openui-text-body-sm-heavy",
  "large-heavy": "--openui-text-body-lg-heavy",
};

export const BUTTON_VARIANT_MAP: Record<string, "primary" | "secondary" | "tertiary"> = {
  primary: "primary",
  secondary: "secondary",
  ghost: "tertiary",
  tertiary: "tertiary",
};

export const CALLOUT_VARIANT_MAP: Record<string, "info" | "warning" | "success" | "neutral"> = {
  info: "info",
  warning: "warning",
  success: "success",
  error: "warning",
  neutral: "neutral",
};

const MARKDOWN_VARIANT_CLASSES: Record<string, string> = {
  clear: "",
  card: "openui-markdown-renderer-card",
  sunk: "openui-markdown-renderer-card-sunk",
};

const REMARK_PLUGINS: [typeof remarkGfm, { singleTilde: boolean }][] = [[remarkGfm, { singleTilde: false }]];

export function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

// ── KaTeX 按需懒加载（仅消息含 $$ 公式时加载 katex，不引入 rehype-katex 259KB） ──

type KatexModule = typeof import("katex");
let cachedKatex: KatexModule | null = null;
let katexPromise: Promise<KatexModule> | null = null;

function loadKatex(): Promise<KatexModule> {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  katexPromise ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([mod]) => {
      cachedKatex = (mod.default ?? mod) as KatexModule;
      return cachedKatex;
    },
    (error) => {
      katexPromise = null;
      throw error;
    },
  );
  return katexPromise;
}

type MathToken = { displayMode: boolean; expression: string };

const KATEX_INLINE_PREFIX = "\uE000katex-i:";
const KATEX_DISPLAY_LANG = "openui-katex-display";

function extractMathTokens(markdown: string): { text: string; tokens: MathToken[] } {
  if (!markdown.includes("$$")) return { text: markdown, tokens: [] };
  const tokens: MathToken[] = [];
  // 跳过围栏代码块与行内反引号，避免改写示例代码里的 $$。
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  const rewritten = segments
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment
        .replace(/\$\$\r?\n([\s\S]+?)\r?\n\$\$/g, (_match, expr: string) => {
          const tokenIndex = tokens.push({ displayMode: true, expression: expr.trim() }) - 1;
          return `\n\`\`\`${KATEX_DISPLAY_LANG}\n${tokenIndex}\n\`\`\`\n`;
        })
        .replace(/\$\$([^$\r\n]+?)\$\$/g, (_match, expr: string) => {
          const tokenIndex = tokens.push({ displayMode: false, expression: expr.trim() }) - 1;
          return `\`${KATEX_INLINE_PREFIX}${tokenIndex}\``;
        });
    })
    .join("");
  return { text: rewritten, tokens };
}

function KatexFormula({ displayMode, expression }: MathToken) {
  const [katex, setKatex] = useState<KatexModule | null>(cachedKatex);

  useEffect(() => {
    if (katex) return;
    let cancelled = false;
    void loadKatex()
      .then((mod) => {
        if (!cancelled) setKatex(mod);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [katex]);

  const html = useMemo(() => {
    if (!katex) return null;
    // trust 默认 false，KaTeX 仅输出受控公式 DOM（.katex / .katex-display / .katex-mathml），无任意 HTML 注入风险。
    return katex.renderToString(expression, { displayMode, throwOnError: false });
  }, [displayMode, expression, katex]);

  if (!html) {
    return displayMode ? <div>{expression}</div> : <span>{expression}</span>;
  }
  return displayMode ? (
    <div dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span dangerouslySetInnerHTML={{ __html: html }} />
  );
}

// ── 基础 UI 原语（严格复用 @openuidev/react-ui/components.css 的类名与样式契约） ──

export function OpenUICodeBlockView({ codeString, language }: { codeString: string; language?: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="openui-code-block-wrapper">
      <button
        aria-label={copied ? "Copied to clipboard" : "Copy code"}
        className={clsx(
          "openui-icon-button openui-icon-button-secondary openui-icon-button-small openui-icon-button-square openui-code-block-copy-button",
          { "openui-code-block-copy-button-copied": copied },
        )}
        onClick={() => {
          void navigator.clipboard?.writeText(codeString);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1_000);
        }}
        type="button"
      >
        <span className="openui-icon-button-icon">
          {copied ? <CheckCheck aria-hidden="true" size={14} /> : <Copy aria-hidden="true" size={14} />}
        </span>
      </button>
      <pre className="openui-code-block-syntax-highlighter">
        <code className={language ? `language-${language}` : undefined}>{codeString}</code>
      </pre>
    </div>
  );
}

export function OpenUIMarkdownView({
  className,
  enableMath = false,
  textMarkdown,
  variant,
}: {
  className?: string;
  enableMath?: boolean;
  textMarkdown: string;
  variant?: "clear" | "card" | "sunk";
}) {
  const { text, tokens } = useMemo(
    () => (enableMath ? extractMathTokens(textMarkdown) : { text: textMarkdown, tokens: [] }),
    [enableMath, textMarkdown],
  );

  const components = useMemo<Components>(
    () => ({
      a: ({ children, href, ...props }) => (
        <a {...props} className="openui-markdown-renderer-link" href={href} rel="noopener noreferrer" target="_blank">
          {children}
        </a>
      ),
      code: ({ children, className: codeClassName, ...props }) => {
        const raw = String(children);
        if (codeClassName === `language-${KATEX_DISPLAY_LANG}`) {
          const token = tokens[Number(raw.trim())];
          if (token) return <KatexFormula {...token} />;
        }
        if (!codeClassName && raw.startsWith(KATEX_INLINE_PREFIX)) {
          const token = tokens[Number(raw.slice(KATEX_INLINE_PREFIX.length))];
          if (token) return <KatexFormula {...token} />;
        }
        const match = /language-(\w+)/.exec(codeClassName || "");
        if (match || (!codeClassName && raw.includes("\n"))) {
          return <OpenUICodeBlockView codeString={raw.trim()} language={match?.[1] ?? "text"} />;
        }
        return (
          <code {...props} className={clsx("openui-markdown-renderer-code", codeClassName)}>
            {children}
          </code>
        );
      },
      pre: ({ children }) => <>{children}</>,
      table: ({ children, ...props }) => (
        <div className="openui-table-container">
          <table {...props} className="openui-table">
            {children}
          </table>
        </div>
      ),
      thead: ({ children, ...props }) => (
        <thead {...props} className="openui-table-header">
          {children}
        </thead>
      ),
      tbody: ({ children, ...props }) => (
        <tbody {...props} className="openui-table-body">
          {children}
        </tbody>
      ),
      tr: ({ children, ...props }) => (
        <tr {...props} className="openui-table-row">
          {children}
        </tr>
      ),
      th: ({ children, ...props }) => (
        <th {...props} className="openui-table-head">
          {children}
        </th>
      ),
      td: ({ children, ...props }) => (
        <td {...props} className="openui-table-cell">
          {children}
        </td>
      ),
    }),
    [tokens],
  );

  return (
    <div className={clsx(variant && MARKDOWN_VARIANT_CLASSES[variant], "openui-markdown-renderer", className)}>
      <ReactMarkdown components={components} remarkPlugins={REMARK_PLUGINS} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
}

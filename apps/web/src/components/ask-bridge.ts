import { Schema } from "effect";

import { askScopes, type AskScope } from "@/lib/ask-types";

export type AskLaunchPayload = {
  question?: string;
  contextLabel?: string;
  contextSnippet?: string;
  scope?: AskScope;
  autoSubmit?: boolean;
};

export type AskJumpTarget = {
  href: string;
  pathname: string;
  title: string;
  snippet?: string;
  recordedAt: number;
};

const ASK_OPEN_EVENT = "personal-site:open-ask";
const ASK_JUMP_STORAGE_KEY = "personal-site:ask-jump-highlight";
const ASK_JUMP_TTL_MS = 10_000;

const askLaunchPayloadSchema: Schema.Codec<AskLaunchPayload> = Schema.Struct({
  question: Schema.optional(Schema.String),
  contextLabel: Schema.optional(Schema.String),
  contextSnippet: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.Literals(askScopes)),
  autoSubmit: Schema.optional(Schema.Boolean),
});

const askJumpTargetSchema: Schema.Codec<AskJumpTarget> = Schema.Struct({
  href: Schema.String,
  pathname: Schema.String,
  title: Schema.String,
  snippet: Schema.optional(Schema.String),
  recordedAt: Schema.Number,
});

function normalizePathname(pathname: string): string {
  return pathname.replace(/\/+$/u, "") || "/";
}

export function openAskWithContext(payload: AskLaunchPayload): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<AskLaunchPayload>(ASK_OPEN_EVENT, { detail: payload }));
}

export function subscribeAskLaunch(listener: (payload: AskLaunchPayload) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    if (!Schema.is(askLaunchPayloadSchema)(event.detail)) return;
    listener(event.detail);
  };
  window.addEventListener(ASK_OPEN_EVENT, handler);
  return () => window.removeEventListener(ASK_OPEN_EVENT, handler);
}

export function recordAskJumpTarget(target: { href: string; title: string; snippet?: string }): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(target.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    const payload: AskJumpTarget = {
      href: target.href,
      pathname: normalizePathname(url.pathname),
      title: target.title,
      ...(target.snippet ? { snippet: target.snippet } : {}),
      recordedAt: Date.now(),
    };
    window.sessionStorage.setItem(ASK_JUMP_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 忽略非法 URL 或存储配额/禁用异常，不影响正常导航。
  }
}

export function consumeAskJumpTarget(pathname: string): AskJumpTarget | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(ASK_JUMP_STORAGE_KEY);
    if (!raw) return null;
    const target = Schema.decodeUnknownSync(askJumpTargetSchema)(JSON.parse(raw));
    if (Date.now() - target.recordedAt > ASK_JUMP_TTL_MS) {
      window.sessionStorage.removeItem(ASK_JUMP_STORAGE_KEY);
      return null;
    }
    if (target.pathname !== normalizePathname(pathname)) return null;
    window.sessionStorage.removeItem(ASK_JUMP_STORAGE_KEY);
    return target;
  } catch {
    try {
      window.sessionStorage.removeItem(ASK_JUMP_STORAGE_KEY);
    } catch {
      // 存储不可用时直接降级为无高亮。
    }
    return null;
  }
}

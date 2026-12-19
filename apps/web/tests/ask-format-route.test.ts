// @vitest-environment node
import { EventType, vercelAIAdapter } from "@openuidev/react-headless";
import { Effect } from "effect";
import { beforeEach, expect, it, vi } from "vitest";

import { ASK_SOURCES_TOOL_NAME } from "@/lib/ask-types";

const mocks = vi.hoisted(() => ({ answer: vi.fn(), sources: [] as unknown[] }));
vi.mock("@/lib/ask-guardrail.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ask-guardrail.server")>()),
  checkAskGuardrail: () => Effect.succeed({ action: "pass" as const }),
}));
vi.mock("@/lib/ask-limiter.server", () => ({ checkAskRateLimit: () => Effect.succeed({ allowed: true }) }));
vi.mock("@/lib/ask-search.server", () => ({ searchAskDocuments: () => Effect.succeed(mocks.sources) }));
vi.mock("@/lib/ask-session.server", () => ({
  readAskSessionGuardrailContext: () => Effect.succeed(""),
  streamAskAnswer: (options: { onText: (text: string) => void; format?: string }) => Effect.sync(() => {
    mocks.answer(options.format);
    options.onText(options.format === "openui" ? 'root = Stack([TextContent("回答")])' : "回答");
  }),
}));

import { Route } from "../src/routes/api/ask";

// vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
const POST = (Route.options.server!.handlers as { POST: (ctx: { request: Request }) => Response | Promise<Response> }).POST;

beforeEach(() => { mocks.sources = []; mocks.answer.mockClear(); });
const request = (format?: string) => new Request("http://localhost/api/ask", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ visitorId: "visitor-1234567890", conversationId: "conversation-1234567890", question: "公开资料", scope: "all", ...(format ? { format } : {}) }),
});

it.each([undefined, "openui"])("formats the no-results response for %s without calling a model", async (format) => {
  const response = await POST({ request: request(format) });
  const text = await response.text();
  expect(text.includes("root = Stack")).toBe(format === "openui");
  expect(text).toContain("现有公开资料不足以确认");
  if (format === "openui") {
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(text).toContain("补充相关背景");
    expect(text).not.toContain("检索范围");
    expect(text.indexOf('"type":"text-delta"')).toBeLessThan(text.indexOf(`"toolName":"${ASK_SOURCES_TOOL_NAME}"`));
    expect(text.indexOf(`"toolName":"${ASK_SOURCES_TOOL_NAME}"`)).toBeLessThan(text.indexOf("data: [DONE]"));
  } else {
    expect(text).toContain("切换检索范围");
    expect(text).not.toContain("补充相关背景");
    expect(text.indexOf("event: text")).toBeLessThan(text.indexOf("event: sources"));
    expect(text.indexOf("event: sources")).toBeLessThan(text.indexOf("event: done"));
  }
  expect(mocks.answer).not.toHaveBeenCalled();
});

it.each([undefined, "openui"])("preserves the requested output format and stream order for %s", async (format) => {
  mocks.sources = [{ id: "public-source", title: "公开来源" }];
  const response = await POST({ request: request(format) });
  const text = await response.clone().text();
  expect(mocks.answer).toHaveBeenCalledWith(format);
  if (format === "openui") {
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(text.includes("root = Stack")).toBe(true);
    expect(text.indexOf('"type":"text-delta"')).toBeLessThan(text.indexOf(`"toolName":"${ASK_SOURCES_TOOL_NAME}"`));
    expect(text.indexOf(`"toolName":"${ASK_SOURCES_TOOL_NAME}"`)).toBeLessThan(text.indexOf("data: [DONE]"));

    const events = [];
    for await (const event of vercelAIAdapter().parse(response)) {
      events.push(event);
    }
    const textContent = events
      .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
      .map((event) => event.delta)
      .join("");
    expect(textContent).toBe('root = Stack([TextContent("回答")])');
    const sourceStart = events.find((event) => event.type === EventType.TOOL_CALL_START);
    expect(sourceStart?.toolCallName).toBe(ASK_SOURCES_TOOL_NAME);
    const sourceResult = events.find((event) => event.type === EventType.TOOL_CALL_RESULT);
    expect(sourceResult && JSON.parse(sourceResult.content)).toEqual(mocks.sources);
    return;
  }
  expect(text.includes("root = Stack")).toBe(false);
  expect(text.indexOf("event: text")).toBeLessThan(text.indexOf("event: sources"));
  expect(text.indexOf("event: sources")).toBeLessThan(text.indexOf("event: done"));
});

it("rejects unknown output formats", async () => {
  expect((await POST({ request: request("html") })).status).toBe(400);
});

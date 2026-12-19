// @vitest-environment node
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: "",
  guardrail: vi.fn(),
  rateLimit: vi.fn((_ip: string) => Effect.succeed({ allowed: true, retryAfterSeconds: 0 })),
  searched: vi.fn(),
}));
vi.mock("@/lib/ask-limiter.server", () => ({ checkAskRateLimit: mocks.rateLimit }));
vi.mock("@/lib/ask-guardrail.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ask-guardrail.server")>()),
  checkAskGuardrail: mocks.guardrail,
}));
vi.mock("@/lib/ask-search.server", () => ({
  searchAskDocuments: () => {
    mocks.searched();
    return Effect.succeed([{ id: "fixture", title: "公开来源", content: "x", publishedAt: null, scope: "profile", section: null, sourceId: "s", sourceUrl: "u" }]);
  },
}));
vi.mock("@/lib/ask-session.server", () => ({
  readAskSessionGuardrailContext: () => Effect.succeed(mocks.context),
  streamAskAnswer: ({ onText }: { onText: (text: string) => void }) => Effect.sync(() => onText("回答")),
}));

import { resetAskGuardrailCircuit } from "@/lib/ask-guardrail.server";
import { Route } from "../src/routes/api/ask";

const POST = (Route.options.server!.handlers as { POST: (ctx: { request: Request }) => Response | Promise<Response> }).POST;
const request = (headers: Record<string, string> = {}) =>
  POST({
    request: new Request("http://localhost/api/ask", {
      body: JSON.stringify({ conversationId: "c".repeat(20), question: "你的工程经历是什么？", scope: "all", visitorId: "v".repeat(20) }),
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    }),
  });

afterEach(() => {
  mocks.context = "";
  resetAskGuardrailCircuit();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("returns 400 with the guardrail message and never searches when blocked", async () => {
  mocks.guardrail.mockReturnValue(Effect.succeed({ action: "block", probabilities: {}, reason: "jailbreak" }));
  const response = await request();
  expect(response.status).toBe(400);
  expect((await response.json()).error).toContain("无法处理");
  expect(mocks.searched).not.toHaveBeenCalled();
});

it("proceeds to search and streams when the guardrail passes, forwarding session context", async () => {
  mocks.context = "用户：上一轮问题\n助手：上一轮回答";
  mocks.guardrail.mockReturnValue(Effect.succeed({ action: "pass" }));
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("回答");
  expect(mocks.guardrail).toHaveBeenCalledWith("你的工程经历是什么？", { context: mocks.context });
  expect(mocks.searched).toHaveBeenCalled();
});

it("fails open on a single transient guardrail error", async () => {
  mocks.guardrail.mockReturnValue(Effect.fail(new Error("guardrail down")));
  const response = await request();
  expect(response.status).toBe(200);
  expect(mocks.searched).toHaveBeenCalled();
});

it("fails closed with 503 after sustained consecutive guardrail outages", async () => {
  mocks.guardrail.mockReturnValue(Effect.fail(new Error("guardrail down")));
  expect((await request()).status).toBe(200);
  expect((await request()).status).toBe(200);

  // 第三次连续失败触发熔断，直接返回 503，不再检索也不放行到主模型。
  mocks.searched.mockClear();
  const tripped = await request();
  expect(tripped.status).toBe(503);
  expect(mocks.searched).not.toHaveBeenCalled();

  // 熔断打开期间直接拒绝，不再重复请求护栏。
  mocks.guardrail.mockClear();
  const shortCircuited = await request();
  expect(shortCircuited.status).toBe(503);
  expect(mocks.guardrail).not.toHaveBeenCalled();
  expect(mocks.searched).not.toHaveBeenCalled();
});

it("ignores forged x-real-ip outside Vercel and prefers x-vercel-forwarded-for on Vercel", async () => {
  mocks.guardrail.mockReturnValue(Effect.succeed({ action: "pass" }));
  vi.stubEnv("VERCEL", "");
  await request({ "x-real-ip": "198.51.100.9", "x-forwarded-for": "198.51.100.8" });
  expect(mocks.rateLimit).toHaveBeenLastCalledWith("local");

  vi.stubEnv("VERCEL", "1");
  await request({ "x-vercel-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.9" });
  expect(mocks.rateLimit).toHaveBeenLastCalledWith("203.0.113.7");
});

it("rejects oversized request bodies with 413 and no-store before JSON parsing", async () => {
  const byHeader = await POST({
    request: new Request("http://localhost/api/ask", {
      body: JSON.stringify({ conversationId: "c".repeat(20), question: "你好", scope: "all", visitorId: "v".repeat(20) }),
      headers: { "content-length": "16385", "content-type": "application/json" },
      method: "POST",
    }),
  });
  expect(byHeader.status).toBe(413);
  expect(byHeader.headers.get("cache-control")).toBe("no-store");
  expect((await byHeader.json()).error).toContain("请求体过大");

  const oversizedBody = JSON.stringify({
    conversationId: "c".repeat(20),
    question: "字".repeat(6_000),
    scope: "all",
    visitorId: "v".repeat(20),
  });
  expect(Buffer.byteLength(oversizedBody, "utf8")).toBeGreaterThan(16_384);
  const byActualBytes = await POST({
    request: new Request("http://localhost/api/ask", {
      body: oversizedBody,
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
  });
  expect(byActualBytes.status).toBe(413);
  expect(byActualBytes.headers.get("cache-control")).toBe("no-store");
  expect((await byActualBytes.json()).error).toContain("请求体过大");
  expect(mocks.guardrail).not.toHaveBeenCalled();
  expect(mocks.searched).not.toHaveBeenCalled();
});

// @vitest-environment node
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  blockSearch: false,
  ready: Promise.withResolvers<AbortSignal>(),
  stopped: vi.fn(),
  finished: vi.fn(),
  answer: vi.fn(),
}));
vi.mock("@/lib/ask-guardrail.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ask-guardrail.server")>()),
  checkAskGuardrail: () => Effect.succeed({ action: "pass" as const }),
}));
vi.mock("@/lib/ask-limiter.server", () => ({ checkAskRateLimit: () => Effect.succeed({ allowed: true }) }));
const blocked = () => Effect.tryPromise((signal) => {
  mocks.ready.resolve(signal);
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      mocks.stopped();
      reject(signal.reason);
    }, { once: true });
  });
}).pipe(Effect.ensuring(Effect.sync(() => mocks.finished())));
vi.mock("@/lib/ask-search.server", () => ({ searchAskDocuments: () => mocks.blockSearch
  ? blocked()
  : Effect.succeed([{ id: "fixture", title: "公开来源" }]),
}));
vi.mock("@/lib/ask-session.server", () => ({
  readAskSessionGuardrailContext: () => Effect.succeed(""),
  streamAskAnswer: () => {
    mocks.answer();
    return blocked();
  },
}));

import { Route } from "../src/routes/api/ask";

// vitest 不经过 TanStack 的 vite 插件：server handlers 挂在 route options 上。
const POST = (Route.options.server!.handlers as { POST: (ctx: { request: Request }) => Response | Promise<Response> }).POST;

beforeEach(() => {
  mocks.ready = Promise.withResolvers<AbortSignal>();
  mocks.blockSearch = false;
});
afterEach(() => vi.clearAllMocks());

it.each([
  { blockSearch: false, format: undefined },
  { blockSearch: true, format: undefined },
  { blockSearch: false, format: "openui" },
  { blockSearch: true, format: "openui" },
])("cancelling the SSE body interrupts the producer while search is pending $blockSearch (format=$format)", async ({ blockSearch, format }) => {
  mocks.blockSearch = blockSearch;
  const request = new Request("http://localhost/api/ask", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ visitorId: "visitor-1234567890", conversationId: "conversation-1234567890", question: "公开资料", scope: "all", ...(format ? { format } : {}) }),
  });
  const response = await POST({ request });
  const producerSignal = await mocks.ready.promise;
  const reader = response.body?.getReader();
  expect(reader).toBeDefined();
  await reader?.cancel();
  expect(request.signal.aborted).toBe(false);
  expect(producerSignal.aborted).toBe(true);
  expect(mocks.stopped).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(mocks.finished).toHaveBeenCalledTimes(1));
  expect(mocks.answer).toHaveBeenCalledTimes(blockSearch ? 0 : 1);
});

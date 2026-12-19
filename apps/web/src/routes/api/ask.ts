import { createFileRoute } from "@tanstack/react-router";
import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import { Effect, Result, Schema } from "effect";

import {
  checkAskGuardrail,
  guardrailMessage,
  isAskGuardrailCircuitOpen,
  recordAskGuardrailFailure,
  recordAskGuardrailSuccess,
} from "@/lib/ask-guardrail.server";
import { checkAskRateLimit } from "@/lib/ask-limiter.server";
import { searchAskDocuments } from "@/lib/ask-search.server";
import {
  readAskSessionGuardrailContext,
  streamAskAnswer,
  type AskSessionCarrier,
} from "@/lib/ask-session.server";
import { ASK_SOURCES_TOOL_NAME, askIdPattern, askScopes } from "@/lib/ask-types";

const MAX_ASK_BODY_BYTES = 16_384;

const sessionSchema = Schema.Struct({
  conversationId: Schema.String.check(Schema.isPattern(askIdPattern)),
  visitorId: Schema.String.check(Schema.isPattern(askIdPattern)),
});

const requestSchema = Schema.Struct({
  ...sessionSchema.fields,
  format: Schema.optional(Schema.Literals(["text", "openui"])),
  question: Schema.Trim.check(Schema.isMinLength(2)).check(Schema.isMaxLength(1_000)),
  scope: Schema.Literals(askScopes),
});

const requestBodySchema = Schema.fromJsonString(requestSchema);
const decodeRequestBody = Schema.decodeUnknownResult(requestBodySchema);

function payloadTooLargeResponse() {
  return Response.json(
    { error: "请求体过大，请精简提问内容后重试。" },
    { headers: { "Cache-Control": "no-store" }, status: 413 },
  );
}

// 仅在 Vercel 边缘环境下信任平台注入的客户端 IP 头；本地或直连环境忽略可伪造的代理头。
function getClientIp(request: Request) {
  if (process.env.VERCEL !== "1") return "local";
  return (
    request.headers.get("x-vercel-forwarded-for")?.split(",").at(-1)?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ||
    "local"
  );
}

function sseEvent(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export const Route = createFileRoute("/api/ask")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // 限流只依赖 IP，提到请求体解析之前，被限的请求不必先读完整 body。
        let limit;
        try {
          limit = await Effect.runPromise(checkAskRateLimit(getClientIp(request)), { signal: request.signal });
        } catch (error) {
          if (request.signal.aborted) return new Response(null, { status: 499 });
          console.error("Public ask shared rate limit failed", error);
          return Response.json({ error: "问答服务暂时不可用，请稍后再试。" }, { status: 503 });
        }
        if (!limit.allowed) {
          return Response.json(
            { error: "提问过于频繁，请稍后再试。" },
            { headers: { "Retry-After": String(limit.retryAfterSeconds) }, status: 429 },
          );
        }

        const contentLength = Number(request.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > MAX_ASK_BODY_BYTES) {
          return payloadTooLargeResponse();
        }

        const rawBody = await request.text().catch(() => null);
        if (rawBody !== null && Buffer.byteLength(rawBody, "utf8") > MAX_ASK_BODY_BYTES) {
          return payloadTooLargeResponse();
        }

        const parsed = decodeRequestBody(rawBody);
        if (Result.isFailure(parsed)) return Response.json({ error: "问题、范围或浏览器会话标识无效。" }, { status: 400 });

        if (isAskGuardrailCircuitOpen()) {
          return Response.json({ error: "问答服务暂时不可用，请稍后再试。" }, { status: 503 });
        }

        const sessionCarrier: AskSessionCarrier = {};
        let sessionContext = "";
        try {
          sessionContext = await Effect.runPromise(
            readAskSessionGuardrailContext(
              parsed.success.visitorId,
              parsed.success.conversationId,
              sessionCarrier,
            ).pipe(Effect.catch(() => Effect.succeed(""))),
            { signal: request.signal },
          );
        } catch {
          if (request.signal.aborted) return new Response(null, { status: 499 });
        }

        // 护栏：越狱 / 索取私密数据 / 离题。单次瞬时失败放行，连续失败熔断为 503，
        // 避免护栏持续不可用时主模型长期无保护运行。
        let verdict;
        try {
          verdict = await Effect.runPromise(
            checkAskGuardrail(parsed.success.question, { context: sessionContext }).pipe(
              Effect.tap(() => Effect.sync(() => recordAskGuardrailSuccess())),
              Effect.catch((error) => {
                console.error("Public ask guardrail failed", error);
                const action: "pass" | "unavailable" = recordAskGuardrailFailure() ? "unavailable" : "pass";
                return Effect.succeed({ action });
              }),
            ),
            { signal: request.signal },
          );
        } catch (error) {
          if (request.signal.aborted) return new Response(null, { status: 499 });
          console.error("Public ask guardrail aborted unexpectedly", error);
          return Response.json({ error: "问答服务暂时不可用，请稍后再试。" }, { status: 503 });
        }
        if (verdict.action === "unavailable") {
          return Response.json({ error: "问答服务暂时不可用，请稍后再试。" }, { status: 503 });
        }
        if (verdict.action === "block") {
          return Response.json({ error: guardrailMessage(verdict.reason) }, { status: 400 });
        }

        const cancellation = new AbortController();
        const signal = AbortSignal.any([request.signal, cancellation.signal]);
        if (parsed.success.format === "openui") {
          const textId = "ask-answer";
          const sourcesToolCallId = "ask-sources";
          // 手动创建可取消的 ReadableStream：AI SDK createUIMessageStream({ execute })
          // 的 cancel 不会中止 execute，客户端断连时需直接中断检索与模型生成。
          const stream = new ReadableStream<UIMessageChunk>({
            async start(controller) {
              let stepStarted = false;
              let textStarted = false;
              let textEnded = false;
              const ensureStepStarted = () => {
                if (stepStarted) return;
                stepStarted = true;
                controller.enqueue({ type: "start-step" });
              };
              const ensureTextStarted = () => {
                ensureStepStarted();
                if (textStarted) return;
                textStarted = true;
                controller.enqueue({ type: "text-start", id: textId });
              };
              const ensureTextEnded = () => {
                if (!textStarted || textEnded) return;
                textEnded = true;
                controller.enqueue({ type: "text-end", id: textId });
              };
              try {
                const sources = await Effect.runPromise(searchAskDocuments(parsed.success.question, parsed.success.scope), {
                  signal,
                });
                if (sources.length === 0) {
                  const message = "现有公开资料不足以确认这个问题。你可以换一个更具体的关键词，或在问题里补充相关背景后再试。";
                  ensureTextStarted();
                  controller.enqueue({
                    type: "text-delta",
                    id: textId,
                    delta: `root = Stack([TextContent(${JSON.stringify(message)})])`,
                  });
                  ensureTextEnded();
                  controller.enqueue({
                    type: "tool-input-available",
                    toolCallId: sourcesToolCallId,
                    toolName: ASK_SOURCES_TOOL_NAME,
                    input: { scope: parsed.success.scope },
                  });
                  controller.enqueue({
                    type: "tool-output-available",
                    toolCallId: sourcesToolCallId,
                    output: [],
                  });
                  controller.enqueue({ type: "finish-step" });
                  return;
                }

                let sourcesSent = false;
                const emitSources = () => {
                  if (sourcesSent) return;
                  sourcesSent = true;
                  ensureStepStarted();
                  ensureTextEnded();
                  controller.enqueue({
                    type: "tool-input-available",
                    toolCallId: sourcesToolCallId,
                    toolName: ASK_SOURCES_TOOL_NAME,
                    input: { scope: parsed.success.scope },
                  });
                  controller.enqueue({
                    type: "tool-output-available",
                    toolCallId: sourcesToolCallId,
                    output: sources,
                  });
                };
                await Effect.runPromise(
                  streamAskAnswer({
                    conversationId: parsed.success.conversationId,
                    format: parsed.success.format,
                    onAnswerComplete: emitSources,
                    onText: (delta) => {
                      ensureTextStarted();
                      controller.enqueue({ type: "text-delta", id: textId, delta });
                    },
                    prefetchedSession: sessionCarrier.snapshot,
                    question: parsed.success.question,
                    // 客户端断连即中止生成，不再为已离开的访客烧 token。
                    signal,
                    sources,
                    visitorId: parsed.success.visitorId,
                  }),
                  { signal },
                );
                emitSources();
                controller.enqueue({ type: "finish-step" });
              } catch (error) {
                if (signal.aborted) return;
                console.error("Public ask request failed", error);
                controller.enqueue({ type: "error", errorText: "回答暂时不可用，请稍后重试。" });
              } finally {
                if (!cancellation.signal.aborted) controller.close();
              }
            },
            cancel(reason) {
              cancellation.abort(reason);
            },
          });

          return createUIMessageStreamResponse({
            headers: { "Cache-Control": "no-cache, no-transform" },
            stream,
          });
        }

        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const write = (event: string, data: unknown) => controller.enqueue(encoder.encode(sseEvent(event, data)));
            try {
              const sources = await Effect.runPromise(searchAskDocuments(parsed.success.question, parsed.success.scope), {
                signal,
              });
              if (sources.length === 0) {
                const message = "现有公开资料不足以确认这个问题。你可以换一个更具体的关键词，或切换检索范围后再试。";
                write("text", { delta: message });
                write("sources", { sources });
                write("done", {});
                return;
              }

              let sourcesSent = false;
              const emitSources = () => {
                if (sourcesSent) return;
                sourcesSent = true;
                write("sources", { sources });
              };
              await Effect.runPromise(
                streamAskAnswer({
                  conversationId: parsed.success.conversationId,
                  format: parsed.success.format,
                  onAnswerComplete: emitSources,
                  onText: (delta) => write("text", { delta }),
                  prefetchedSession: sessionCarrier.snapshot,
                  question: parsed.success.question,
                  // 客户端断连即中止生成，不再为已离开的访客烧 token。
                  signal,
                  sources,
                  visitorId: parsed.success.visitorId,
                }),
                { signal },
              );
              emitSources();
              write("done", {});
            } catch (error) {
              if (signal.aborted) return;
              console.error("Public ask request failed", error);
              write("error", { message: "回答暂时不可用，请稍后重试。" });
            } finally {
              if (!cancellation.signal.aborted) controller.close();
            }
          },
          cancel(reason) {
            cancellation.abort(reason);
          },
        });

        return new Response(stream, {
          headers: {
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "Content-Type": "text/event-stream; charset=utf-8",
            "X-Accel-Buffering": "no",
          },
        });
      },
    },
  },
});

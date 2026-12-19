"use client";

import { EventType, vercelAIAdapter } from "@openuidev/react-headless";
import { Effect } from "effect";
import { io } from "@site/effect";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { readAskChatSnapshot, writeAskChatDraft, writeAskChatMessages, type ChatMessage } from "@/components/ask-chat-snapshot";
import { ASK_SOURCES_TOOL_NAME, askIdPattern, type AskSource } from "@/lib/ask-types";

const askStreamAdapter = vercelAIAdapter();

function withAbortableBody(response: Response, signal: AbortSignal): Response {
  const source = response.body!.getReader();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const abort = () => {
        void source.cancel().catch(() => {});
        try {
          controller.close();
        } catch {}
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      try {
        while (true) {
          const { done, value } = await source.read();
          if (signal.aborted) break;
          if (done) {
            try {
              controller.close();
            } catch {}
            break;
          }
          controller.enqueue(value);
        }
      } catch (error) {
        if (!signal.aborted) controller.error(error);
      } finally {
        signal.removeEventListener("abort", abort);
        source.releaseLock();
      }
    },
    cancel(reason) {
      return source.cancel(reason).catch(() => {});
    },
  });
  return new Response(body, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
}

function readOrCreateId(storageName: "localStorage" | "sessionStorage", key: string) {
  const id = crypto.randomUUID();
  try {
    const storage = window[storageName];
    const stored = storage.getItem(key);
    if (stored && askIdPattern.test(stored)) return stored;
    storage.setItem(key, id);
  } catch {} // 存储被禁用时，当前抽屉仍使用内存中的随机标识。
  return id;
}

export function useAskConversation(onStarted: () => void) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [restored, setRestored] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const requestController = useRef<AbortController | null>(null);
  // React 提交状态更新前，同步标记阻止双击或回车重入。
  const submitInFlight = useRef(false);
  const snapshotRead = useRef(false);
  const session = useRef<{ conversationId: string; visitorId: string } | null>(null);

  useLayoutEffect(() => {
    // Lazy Markdown 可重新连接 layout effect；一次实例只恢复一次快照。
    if (snapshotRead.current) return;
    snapshotRead.current = true;
    const snapshot = readAskChatSnapshot();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 水合后、绘制前恢复会话，避免草稿闪烁。
    setMessages(snapshot.messages);
    setQuestion(snapshot.question);
    setRestored(true);
  }, []);

  // 各自独立生效：输入草稿只写草稿键，不再序列化整段对话。
  useEffect(() => {
    if (restored) writeAskChatMessages(messages);
  }, [messages, restored]);

  useEffect(() => {
    if (restored) writeAskChatDraft(question);
  }, [question, restored]);

  useEffect(() => () => requestController.current?.abort(), []);

  const updateAssistant = useCallback((id: string, update: (message: ChatMessage) => ChatMessage) => {
    setMessages((current) => current.map((message) => (message.id === id ? update(message) : message)));
  }, []);

  const submitQuestion = useCallback(async (rawQuestion: string, { preserveDraft = false }: { preserveDraft?: boolean } = {}) => {
    const trimmedQuestion = rawQuestion.trim();
    if (!trimmedQuestion || submitInFlight.current) return;
    submitInFlight.current = true;

    session.current ??= {
      conversationId: readOrCreateId("sessionStorage", "personal-site:ask-conversation-id"),
      visitorId: readOrCreateId("localStorage", "personal-site:ask-visitor-id"),
    };
    const identity = session.current;

    const userId = crypto.randomUUID();
    const assistantId = crypto.randomUUID();
    onStarted();
    // 失败重试的问题来自历史消息，保留输入框里正在编辑的草稿。
    if (!preserveDraft) setQuestion("");
    setIsStreaming(true);
    const controller = new AbortController();
    requestController.current = controller;
    setMessages((current) => [
      ...current,
      { citations: [], content: trimmedQuestion, id: userId, isComplete: true, role: "user" },
      { citations: [], content: "", id: assistantId, isComplete: false, role: "assistant" },
    ]);

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const response = yield* io("ask.request", (signal) =>
              fetch("/api/ask", {
                body: JSON.stringify({
                  conversationId: identity.conversationId,
                  format: "openui",
                  question: trimmedQuestion,
                  scope: "all",
                  visitorId: identity.visitorId,
                }),
                headers: { "Content-Type": "application/json" },
                method: "POST",
                signal: AbortSignal.any([signal, controller.signal]),
              }),
            );
            if (!response.ok || !response.body) {
              const payload = yield* io(
                "ask.error",
                () => response.json().catch(() => null) as Promise<{ error?: unknown } | null>,
              );
              return yield* Effect.fail(
                new Error(typeof payload?.error === "string" ? payload.error : "回答暂时不可用，请稍后重试。"),
              );
            }

            const iterable = askStreamAdapter.parse(withAbortableBody(response, controller.signal));
            const iterator = yield* Effect.acquireRelease(
              Effect.sync(() => iterable[Symbol.asyncIterator]()),
              (active) =>
                io("ask.cancel", async () => {
                  await active.return?.();
                }).pipe(Effect.catch(() => Effect.void)),
            );
            const sourcesToolCallIds = new Set<string>();
            while (true) {
              const { done, value: event } = yield* io("ask.read", () => iterator.next());
              if (controller.signal.aborted || done) break;
              switch (event.type) {
                case EventType.TEXT_MESSAGE_CONTENT:
                  if (event.delta) {
                    updateAssistant(assistantId, (message) => ({
                      ...message,
                      content: `${message.content}${event.delta}`,
                    }));
                  }
                  break;
                case EventType.TOOL_CALL_START:
                  if (event.toolCallName === ASK_SOURCES_TOOL_NAME) sourcesToolCallIds.add(event.toolCallId);
                  break;
                case EventType.TOOL_CALL_RESULT: {
                  if (!sourcesToolCallIds.has(event.toolCallId)) break;
                  let parsed: unknown = null;
                  try {
                    parsed = JSON.parse(event.content);
                  } catch {
                    break;
                  }
                  if (Array.isArray(parsed)) {
                    updateAssistant(assistantId, (message) => ({
                      ...message,
                      citations: parsed as AskSource[],
                    }));
                  }
                  break;
                }
                case EventType.RUN_ERROR: {
                  const message = typeof event.message === "string" && event.message
                    ? event.message
                    : "回答暂时不可用，请稍后重试。";
                  updateAssistant(assistantId, (current) => ({
                    ...current,
                    interruption: { kind: "error", message },
                    isComplete: true,
                  }));
                  break;
                }
              }
            }
            updateAssistant(assistantId, (current) => controller.signal.aborted
              ? {
                  ...current,
                  interruption: { kind: "stopped", message: "已停止生成。" },
                  isComplete: true,
                }
              : { ...current, isComplete: true });
          }),
        ),
        { signal: controller.signal },
      );
    } catch (error) {
      const stopped = controller.signal.aborted;
      const message = stopped
        ? "已停止生成。"
        : error instanceof Error
          ? error.message
          : "回答暂时不可用，请稍后重试。";
      updateAssistant(assistantId, (current) => ({
        ...current,
        interruption: { kind: stopped ? "stopped" : "error", message },
        isComplete: true,
      }));
    } finally {
      submitInFlight.current = false;
      requestController.current = null;
      setIsStreaming(false);
    }
  }, [onStarted, updateAssistant]);

  const submit = (suggestion?: string, options?: { preserveDraft?: boolean }) => {
    return submitQuestion(suggestion ?? question, options);
  };

  return {
    isStreaming,
    messages,
    question,
    setQuestion,
    stop: () => requestController.current?.abort(),
    submit,
    submitQuestion,
  };
}

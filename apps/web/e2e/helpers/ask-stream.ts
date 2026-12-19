import type { Browser } from "@e2e-dev/web";
import type { JsonValue } from "e2e";

// 控制公开 Ask AI SDK UIMessage SSE 的片段与完成时机，测试无需真实检索或模型。
export function installEmitAskMock(browser: Browser) {
  return browser.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    const controls = window as typeof window & { emitAsk: (event: string, data: unknown) => void };
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith("/api/ask")) return originalFetch(input, init);
      let textStarted = false;
      let textEnded = false;
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          const send = (chunk: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          init?.signal?.addEventListener("abort", () => {
            try { controller.close(); } catch {}
          }, { once: true });
          controls.emitAsk = (event, data) => {
            const payload = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
            if (event === "text") {
              if (!textStarted) {
                textStarted = true;
                send({ type: "start-step" });
                send({ type: "text-start", id: "ask-answer" });
              }
              send({ type: "text-delta", id: "ask-answer", delta: payload.delta });
            } else if (event === "sources") {
              send({ type: "tool-input-available", toolCallId: "ask-sources", toolName: "ask_sources", input: { scope: "all" } });
              send({ type: "tool-output-available", toolCallId: "ask-sources", output: payload.sources });
            } else if (event === "error") {
              send({ type: "error", errorText: payload.message });
            } else if (event === "done") {
              if (textStarted && !textEnded) {
                textEnded = true;
                send({ type: "text-end", id: "ask-answer" });
              }
              send({ type: "finish-step" });
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            }
          };
        },
      }), { headers: { "Content-Type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } }));
    };
  });
}

export function emitAsk(browser: Browser, event: string, data: JsonValue) {
  return browser.evaluate(({ event, data }: { event: string; data: JsonValue }) => {
    (window as typeof window & { emitAsk: (event: string, data: unknown) => void }).emitAsk(event, data);
    return null;
  }, { event, data });
}

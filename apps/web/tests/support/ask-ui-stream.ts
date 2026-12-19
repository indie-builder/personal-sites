import { act } from "@testing-library/react";

export function createMockAskStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let textStarted = false;
  let textEnded = false;

  const fetchResponse = (_url: string, init: RequestInit) => {
    textStarted = false;
    textEnded = false;
    return Promise.resolve(new Response(
      new ReadableStream<Uint8Array>({
        start(nextController) {
          controller = nextController;
          init.signal?.addEventListener("abort", () => {
            nextController.error(new DOMException("Aborted", "AbortError"));
          });
        },
      }),
      { headers: { "Content-Type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } },
    ));
  };

  const emit = async (event: string, data: Record<string, unknown>) => {
    const encoder = new TextEncoder();
    const send = (chunk: unknown) => controller?.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
    await act(async () => {
      if (event === "text") {
        if (!textStarted) {
          textStarted = true;
          send({ type: "start-step" });
          send({ type: "text-start", id: "ask-answer" });
        }
        send({ type: "text-delta", id: "ask-answer", delta: data.delta });
      } else if (event === "sources") {
        send({ type: "tool-input-available", toolCallId: "ask-sources", toolName: "ask_sources", input: { scope: "all" } });
        send({ type: "tool-output-available", toolCallId: "ask-sources", output: data.sources });
      } else if (event === "error") {
        send({ type: "error", errorText: data.message });
      } else if (event === "done") {
        if (textStarted && !textEnded) {
          textEnded = true;
          send({ type: "text-end", id: "ask-answer" });
        }
        send({ type: "finish-step" });
        controller?.enqueue(encoder.encode("data: [DONE]\n\n"));
      }
    });
  };

  const close = () => act(async () => controller?.close());

  return { close, emit, fetchResponse };
}

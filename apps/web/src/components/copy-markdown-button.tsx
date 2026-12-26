"use client";

import { io } from "@site/effect";
import { Effect } from "effect";
import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import styles from "./copy-markdown-button.module.css";

type CopyMarkdownState = "idle" | "loading" | "copied" | "failed";

export function CopyMarkdownButton({
  type,
  id,
  label = "复制 MD",
}: {
  type: "curation" | "open-source" | "ai-news";
  id: string;
  label?: string;
}) {
  const [state, setState] = useState<CopyMarkdownState>("idle");
  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const scheduleReset = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setState("idle");
      timerRef.current = null;
    }, 2_400);
  };

  const handleCopy = () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    setState("loading");
    const endpoint = `/api/markdown?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`;
    const copyEffect = Effect.gen(function* () {
      const markdown = yield* io("copy-markdown.fetch", async (signal) => {
        const response = await fetch(endpoint, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      });
      yield* io("copy-markdown.clipboard", () => navigator.clipboard.writeText(markdown));
    });

    void Effect.runPromise(copyEffect, { signal: controller.signal }).then(
      () => {
        if (controller.signal.aborted) return;
        setState("copied");
        scheduleReset();
      },
      () => {
        if (controller.signal.aborted) return;
        setState("failed");
        scheduleReset();
      },
    );
  };

  const text =
    state === "loading"
      ? "准备中…"
      : state === "copied"
        ? "已复制 MD"
        : state === "failed"
          ? "复制失败"
          : label;

  return (
    <button
      aria-live="polite"
      className={styles.button}
      data-state={state}
      disabled={state === "loading"}
      onClick={handleCopy}
      type="button"
    >
      {state === "copied" ? (
        <Check aria-hidden="true" size={13} strokeWidth={2} />
      ) : (
        <Copy aria-hidden="true" size={13} strokeWidth={1.75} />
      )}
      <span>{text}</span>
    </button>
  );
}

"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { applyPromptSlots, extractPromptSlots, segmentPromptText } from "@/lib/prompt-slots";

import styles from "./prompt-workbench.module.css";

type ViewMode = "both" | "original" | "translation";

const VIEW_MODES: readonly { id: ViewMode; label: string }[] = [
  { id: "both", label: "对照" },
  { id: "original", label: "仅原文" },
  { id: "translation", label: "仅译文" },
];

function WorkbenchCopyButton({
  label,
  primary = false,
  text,
}: {
  label: string;
  primary?: boolean;
  text: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2_400);
  };

  return (
    <button
      aria-live="polite"
      className={primary ? `${styles.copyButton} ${styles.copyButtonPrimary}` : styles.copyButton}
      data-state={state}
      onClick={copy}
      type="button"
    >
      {state === "copied" ? (
        <Check aria-hidden="true" size={13} strokeWidth={2} />
      ) : (
        <Copy aria-hidden="true" size={13} strokeWidth={1.75} />
      )}
      <span>{state === "copied" ? "已复制" : state === "failed" ? "复制失败，请手动选择" : label}</span>
    </button>
  );
}

export function PromptWorkbench({
  originalText,
  translationText,
  quoteText,
  quoteAuthor,
  quoteTranslation,
  media,
}: {
  originalText: string;
  translationText?: string | null;
  quoteText?: string | null;
  quoteAuthor?: string | null;
  quoteTranslation?: string | null;
  media?: ReactNode;
}) {
  const baseId = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [viewMode, setViewMode] = useState<ViewMode>("both");

  const slots = useMemo(() => extractPromptSlots(originalText), [originalText]);
  const segments = useMemo(
    () => segmentPromptText(originalText, slots, values),
    [originalText, slots, values],
  );
  const compiledText = useMemo(
    () => (slots.length > 0 ? applyPromptSlots(originalText, values) : originalText),
    [originalText, slots.length, values],
  );
  const hasFilledValue = useMemo(
    () => slots.some((slot) => (Object.hasOwn(values, slot.token) ? values[slot.token] : "").trim().length > 0),
    [slots, values],
  );

  const hasTranslation = Boolean(
    (translationText && translationText.trim().length > 0)
    || (quoteTranslation && quoteTranslation.trim().length > 0),
  );
  const effectiveView: ViewMode = hasTranslation ? viewMode : "original";
  const showOriginal = effectiveView !== "translation";
  const showTranslation = hasTranslation && effectiveView !== "original";

  return (
    <div className={styles.workbench}>
      {slots.length > 0 ? (
        <section aria-label="提示词变量" className={styles.slotBar}>
          <div className={styles.slotFields}>
            {slots.map((slot, index) => {
              const inputId = `${baseId}-slot-${index}`;
              const currentValue = Object.hasOwn(values, slot.token) ? values[slot.token] : "";
              return (
                <div className={styles.slotField} key={slot.token}>
                  <label className={styles.slotLabel} htmlFor={inputId}>
                    {slot.label}
                  </label>
                  <input
                    className={styles.slotInput}
                    id={inputId}
                    onChange={(event) => {
                      const next = event.target.value;
                      setValues((prev) => ({ ...prev, [slot.token]: next }));
                    }}
                    placeholder={slot.token}
                    type="text"
                    value={currentValue}
                  />
                </div>
              );
            })}
          </div>
          {hasFilledValue ? (
            <button
              className={styles.resetButton}
              onClick={() => setValues({})}
              type="button"
            >
              重置
            </button>
          ) : null}
        </section>
      ) : null}

      <div className={styles.toolbar}>
        <div aria-label="复制操作" className={styles.copyActions} role="group">
          {slots.length > 0 ? (
            <WorkbenchCopyButton label="复制成品" primary text={compiledText} />
          ) : null}
          <WorkbenchCopyButton label="复制原文" primary={slots.length === 0} text={originalText} />
          {hasTranslation && translationText ? (
            <WorkbenchCopyButton label="复制译文" text={translationText} />
          ) : null}
        </div>

        {hasTranslation ? (
          <div aria-label="视图模式" className={styles.viewSwitch} role="group">
            {VIEW_MODES.map((mode) => (
              <button
                aria-pressed={effectiveView === mode.id}
                className={styles.viewButton}
                key={mode.id}
                onClick={() => setViewMode(mode.id)}
                type="button"
              >
                {mode.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div
        className={showOriginal && showTranslation ? `${styles.panes} ${styles.panesSplit}` : styles.panes}
        data-view={effectiveView}
      >
        {showOriginal ? (
          <section aria-label="原始内容" className={styles.pane}>
            {hasTranslation ? <p className={styles.paneLabel}>原文</p> : null}
            <blockquote>
              <p className={styles.promptBody}>
                {segments.map((segment, index) => {
                  switch (segment.kind) {
                    case "text":
                      return <span key={index}>{segment.value}</span>;
                    case "slot":
                      return (
                        <mark
                          className={segment.filled ? styles.slotFilled : styles.slotEmpty}
                          data-filled={segment.filled ? "true" : "false"}
                          key={index}
                          title={segment.label}
                        >
                          {segment.filled ? segment.value : segment.token}
                        </mark>
                      );
                    default: {
                      const _exhaustive: never = segment;
                      return _exhaustive;
                    }
                  }
                })}
              </p>
            </blockquote>

            {quoteText ? (
              <blockquote className={styles.quote}>
                <p>{quoteText}</p>
                {quoteAuthor ? <footer>— {quoteAuthor}</footer> : null}
              </blockquote>
            ) : null}
          </section>
        ) : null}

        {showTranslation ? (
          <section aria-label="中文译文" className={`${styles.pane} ${showOriginal ? styles.paneTranslationSplit : ""}`}>
            <p className={styles.paneLabel}>中文译文 · 机器翻译，保留原文供核对。</p>
            {translationText ? <p className={styles.translationBody}>{translationText}</p> : null}
            {quoteTranslation ? (
              <blockquote className={styles.quote}>
                <p>{quoteTranslation}</p>
                <footer>引用内容译文</footer>
              </blockquote>
            ) : null}
          </section>
        ) : null}
      </div>

      {media ? <div className={styles.media}>{media}</div> : null}
    </div>
  );
}

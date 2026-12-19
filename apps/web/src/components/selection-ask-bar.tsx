"use client";

import { MessageSquareText } from "lucide-react";
import { useEffect, useState } from "react";

import type { AskScope } from "@/lib/ask-types";
import { openAskWithContext } from "./ask-bridge";
import styles from "./selection-ask-bar.module.css";
import { useMediaQuery } from "./use-media-query";

const MIN_SELECTION_LENGTH = 6;
const MAX_SELECTION_LENGTH = 320;
const POPOVER_HEIGHT = 44;
const POPOVER_HALF_WIDTH = 84;
const VIEWPORT_MARGIN = 8;
const DISALLOWED_SELECTOR = 'input, textarea, [contenteditable="true"], [role="dialog"]';

type PopoverState = {
  left: number;
  text: string;
  top: number;
};

type AskAboutEntryButtonProps = {
  contextLabel: string;
  contextSnippet?: string;
  scope: AskScope;
  label?: string;
};

export function AskAboutEntryButton({
  contextLabel,
  contextSnippet,
  scope,
  label = "追问此篇",
}: AskAboutEntryButtonProps) {
  return (
    <button
      className={styles.entryButton}
      type="button"
      onClick={() => {
        openAskWithContext({
          contextLabel,
          contextSnippet: contextSnippet?.slice(0, 480),
          scope,
          question: "",
          autoSubmit: false,
        });
      }}
    >
      <MessageSquareText aria-hidden="true" size={14} strokeWidth={1.75} />
      <span>{label}</span>
    </button>
  );
}

type SelectionAskPopoverProps = {
  containerSelector: string;
  contextLabel: string;
  scope: AskScope;
};

function readValidSelection(containerSelector: string): PopoverState | null {
  const container = document.querySelector(containerSelector);
  if (!container) return null;

  const active = document.activeElement;
  if (
    active instanceof HTMLInputElement
    || active instanceof HTMLTextAreaElement
    || (active instanceof HTMLElement && active.isContentEditable)
    || active?.closest('[role="dialog"]')
  ) {
    return null;
  }

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;

  const ancestorElement = range.commonAncestorContainer instanceof Element
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentElement;
  if (!ancestorElement || ancestorElement.closest(DISALLOWED_SELECTOR)) return null;

  const text = selection.toString().replace(/\s+/gu, " ").trim();
  if (text.length < MIN_SELECTION_LENGTH || text.length > MAX_SELECTION_LENGTH) return null;

  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  if (
    rect.bottom < 0
    || rect.top > window.innerHeight
    || rect.right < 0
    || rect.left > window.innerWidth
  ) {
    return null;
  }

  const preferredTop = rect.top >= POPOVER_HEIGHT + VIEWPORT_MARGIN * 2
    ? rect.top - POPOVER_HEIGHT - VIEWPORT_MARGIN
    : rect.bottom + VIEWPORT_MARGIN;
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - POPOVER_HEIGHT - VIEWPORT_MARGIN);
  const maxLeft = Math.max(POPOVER_HALF_WIDTH, window.innerWidth - POPOVER_HALF_WIDTH);

  return {
    left: Math.min(Math.max(rect.left + rect.width / 2, POPOVER_HALF_WIDTH), maxLeft),
    text,
    top: Math.min(Math.max(preferredTop, VIEWPORT_MARGIN), maxTop),
  };
}

export function SelectionAskPopover({
  containerSelector,
  contextLabel,
  scope,
}: SelectionAskPopoverProps) {
  const compact = useMediaQuery("(max-width: 900px)");
  const [popover, setPopover] = useState<PopoverState | null>(null);

  useEffect(() => {
    if (compact) return;

    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setPopover(readValidSelection(containerSelector));
      });
    };
    sync();

    document.addEventListener("selectionchange", sync);
    document.addEventListener("pointerup", sync);
    document.addEventListener("keyup", sync);
    window.addEventListener("scroll", sync, { capture: true, passive: true });
    window.addEventListener("resize", sync);

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", sync);
      document.removeEventListener("pointerup", sync);
      document.removeEventListener("keyup", sync);
      window.removeEventListener("scroll", sync, { capture: true });
      window.removeEventListener("resize", sync);
    };
  }, [compact, containerSelector]);

  if (compact || !popover) return null;

  return (
    <button
      className={styles.popover}
      style={{ left: popover.left, top: popover.top }}
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        openAskWithContext({
          contextLabel,
          contextSnippet: popover.text,
          scope,
          question: "",
          autoSubmit: false,
        });
        window.getSelection()?.removeAllRanges();
        setPopover(null);
      }}
    >
      <MessageSquareText aria-hidden="true" size={14} strokeWidth={1.75} />
      <span>追问选中内容</span>
    </button>
  );
}

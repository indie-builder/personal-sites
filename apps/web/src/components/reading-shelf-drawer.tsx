"use client";

import { Dialog } from "radix-ui";
import { Bookmark, Check, Copy, Download, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";

import {
  clearSavedItems,
  formatShelfAsMarkdown,
  removeSavedItem,
  toggleSavedItem,
  useIsItemSaved,
  useSavedItems,
  type SavedReadingItem,
} from "./reading-state";
import styles from "./reading-shelf.module.css";

const OPEN_SHELF_EVENT = "personal-site:open-shelf";

export function openReadingShelf(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_SHELF_EVENT));
}

export function ReadingShelfDrawer() {
  const items = useSavedItems();
  const [open, setOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [confirmingClear, setConfirmingClear] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const clearTimer = useRef<number | null>(null);
  const revokeTimers = useRef<Set<number>>(new Set());

  useEffect(() => {
    const onOpen = () => {
      setConfirmingClear(false);
      setOpen(true);
    };
    window.addEventListener(OPEN_SHELF_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_SHELF_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    const timers = revokeTimers.current;
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      if (clearTimer.current !== null) window.clearTimeout(clearTimer.current);
      for (const id of timers) window.clearTimeout(id);
      timers.clear();
    };
  }, []);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) setConfirmingClear(false);
  };

  const handleCopy = async () => {
    const markdown = formatShelfAsMarkdown(items);
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopyState("idle"), 2_400);
  };

  const handleDownload = () => {
    const markdown = formatShelfAsMarkdown(items);
    if (!markdown) return;
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `reading-shelf-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      revokeTimers.current.delete(timer);
    }, 1_000);
    revokeTimers.current.add(timer);
  };

  const handleClear = () => {
    if (!confirmingClear) {
      setConfirmingClear(true);
      if (clearTimer.current !== null) window.clearTimeout(clearTimer.current);
      clearTimer.current = window.setTimeout(() => setConfirmingClear(false), 5_000);
      return;
    }
    if (clearTimer.current !== null) window.clearTimeout(clearTimer.current);
    clearTimer.current = null;
    setConfirmingClear(false);
    clearSavedItems();
  };

  const cancelClear = () => {
    if (clearTimer.current !== null) window.clearTimeout(clearTimer.current);
    clearTimer.current = null;
    setConfirmingClear(false);
  };

  return (
    <Dialog.Root onOpenChange={handleOpenChange} open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content aria-modal="true" className={styles.panel}>
          <div className={styles.header}>
            <div className={styles.titleGroup}>
              <Dialog.Title className={styles.title}>暂存夹</Dialog.Title>
              <span className={styles.count}>{items.length}</span>
            </div>
            <Dialog.Description className="sr-only">
              本地暂存的阅读条目，支持复制或导出为 Markdown 清单。
            </Dialog.Description>
            <Dialog.Close aria-label="关闭暂存夹" className={styles.closeButton} type="button">
              <X aria-hidden="true" size={18} />
            </Dialog.Close>
          </div>

          {items.length > 0 ? (
            <div className={styles.actions}>
              <button
                aria-live="polite"
                className={styles.actionButton}
                onClick={handleCopy}
                type="button"
              >
                {copyState === "copied" ? <Check aria-hidden="true" size={14} /> : <Copy aria-hidden="true" size={14} />}
                <span>
                  {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制 Markdown"}
                </span>
              </button>
              <button className={styles.actionButton} onClick={handleDownload} type="button">
                <Download aria-hidden="true" size={14} />
                <span>导出 .md</span>
              </button>
              <div className={styles.clearGroup}>
                {confirmingClear ? (
                  <button className={styles.actionButton} onClick={cancelClear} type="button">
                    取消
                  </button>
                ) : null}
                <button
                  aria-label={confirmingClear ? "确认清空全部暂存条目" : "清空暂存夹"}
                  className={confirmingClear ? `${styles.actionButton} ${styles.clearConfirm}` : styles.actionButton}
                  onClick={handleClear}
                  type="button"
                >
                  <Trash2 aria-hidden="true" size={14} />
                  <span>{confirmingClear ? "确认清空？" : "清空"}</span>
                </button>
              </div>
            </div>
          ) : null}

          <div className={styles.body}>
            {items.length === 0 ? (
              <p className={styles.empty}>
                还没有暂存的内容。在列表或详情页点击「暂存」，条目会只保存在当前浏览器本地，方便集中阅读或导出为 Markdown。
              </p>
            ) : (
              <ul className={styles.list}>
                {items.map((item) => {
                  const meta = [item.section, item.date].filter(Boolean).join(" · ");
                  return (
                    <li className={styles.item} key={item.id}>
                      <a
                        className={styles.itemLink}
                        href={item.href}
                        onClick={() => handleOpenChange(false)}
                      >
                        {meta ? <span className={styles.itemMeta}>{meta}</span> : null}
                        <span className={styles.itemTitle}>{item.title}</span>
                        {item.summary ? <span className={styles.itemSummary}>{item.summary}</span> : null}
                      </a>
                      <button
                        aria-label={`移除 ${item.title}`}
                        className={styles.removeButton}
                        onClick={() => removeSavedItem(item.id)}
                        type="button"
                      >
                        <X aria-hidden="true" size={15} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SaveToShelfButton({
  className,
  item,
}: {
  className?: string;
  item: Omit<SavedReadingItem, "savedAt">;
}) {
  const saved = useIsItemSaved(item.id);
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    toggleSavedItem(item);
  };

  return (
    <button
      aria-pressed={saved}
      className={className ? `${styles.saveButton} ${className}` : styles.saveButton}
      onClick={handleClick}
      type="button"
    >
      <Bookmark
        aria-hidden="true"
        fill={saved ? "currentColor" : "none"}
        size={14}
        strokeWidth={1.7}
      />
      <span>{saved ? "已暂存" : "暂存"}</span>
    </button>
  );
}

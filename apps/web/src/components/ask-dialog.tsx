"use client";

import { Dialog } from "radix-ui";
import { PanelRightClose, X } from "lucide-react";
import { lazy, Suspense } from "react";
import type { AskLaunchPayload } from "./ask-bridge";
import styles from "./ask-assistant.module.css";

const AskChat = lazy(() => import("./ask-chat").then((module) => ({ default: module.AskChat })));

type AskDialogProps = {
  compact: boolean;
  instant: boolean;
  launch?: { id: number; payload: AskLaunchPayload } | null;
  open: boolean;
  phase: "closed" | "sinking" | "open" | "closing";
  onClose: () => void;
  onConsumeLaunch?: (id: number) => void;
  onRestoreFocus: () => void;
};

export function AskDialog({ compact, instant, launch, open, phase, onClose, onConsumeLaunch, onRestoreFocus }: AskDialogProps) {
  return (
    <Dialog.Root modal={compact} open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <Dialog.Portal>
        {/* Radix 1.1 只按 modal 提供焦点圈闭与背景屏蔽行为，不渲染 aria-modal；移动端全屏面板需要显式标注。 */}
        <Dialog.Content
          aria-modal={compact}
          className={styles.panel}
          data-phase={phase}
          data-instant={instant}
          onInteractOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            document.querySelector<HTMLButtonElement>('[aria-label="关闭问一问"]')?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onRestoreFocus();
          }}
        >
          <Dialog.Title className="sr-only">问一问</Dialog.Title>
          <Dialog.Description className="sr-only">基于陈远公开资料的 AI 助手</Dialog.Description>
          <button className={styles.close} aria-label="关闭问一问" type="button" onClick={onClose}>
            <PanelRightClose className={styles.desktopClose} size={16} />
            <X className={styles.mobileClose} size={20} />
          </button>
          <Suspense fallback={<p className={styles.loading} role="status">正在打开问一问…</p>}>
            <AskChat launch={launch} onConsumeLaunch={onConsumeLaunch} />
          </Suspense>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

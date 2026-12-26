"use client";

import { Dialog } from "radix-ui";
import { X } from "lucide-react";

import styles from "./keyboard-shortcuts.module.css";

type ShortcutRow = {
  description: string;
  keys: readonly string[];
};

type ShortcutGroup = {
  label: string;
  rows: readonly ShortcutRow[];
};

const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    label: "全局",
    rows: [
      { description: "打开全站搜索", keys: ["⌘K", "Ctrl+K", "/"] },
      { description: "切换沉浸阅读", keys: ["f"] },
      { description: "打开暂存夹", keys: ["s"] },
      { description: "打开或关闭快捷键说明", keys: ["?"] },
    ],
  },
  {
    label: "列表",
    rows: [
      { description: "向下 / 向上移动选中项", keys: ["j", "k"] },
      { description: "打开当前选中条目", keys: ["Enter"] },
      { description: "切换上一 / 下一版块", keys: ["[", "]"] },
    ],
  },
  {
    label: "详情",
    rows: [
      { description: "切换较新 / 较早相邻条目", keys: ["←", "→"] },
      { description: "返回当前版块列表", keys: ["Esc"] },
    ],
  },
];

export function KeyboardShortcutsDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  return (
    <Dialog.Root onOpenChange={onOpenChange} open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content aria-modal="true" className={styles.dialog}>
          <div className={styles.header}>
            <Dialog.Title className={styles.title}>键盘快捷键</Dialog.Title>
            <Dialog.Description className="sr-only">
              全站搜索、阅读、列表与详情页的键盘操作说明。
            </Dialog.Description>
            <Dialog.Close aria-label="关闭快捷键说明" className={styles.closeButton} type="button">
              <X aria-hidden="true" size={18} strokeWidth={1.75} />
            </Dialog.Close>
          </div>
          <div className={styles.body}>
            {SHORTCUT_GROUPS.map((group) => (
              <section className={styles.group} key={group.label}>
                <h3 className={styles.groupTitle}>{group.label}</h3>
                <table className={styles.table}>
                  <tbody>
                    {group.rows.map((row) => (
                      <tr key={row.description}>
                        <th scope="row">{row.description}</th>
                        <td>
                          <span className={styles.keys}>
                            {row.keys.map((key, index) => (
                              <span key={key}>
                                {index > 0 ? <span className={styles.keySeparator}> / </span> : null}
                                <kbd className={styles.kbd}>{key}</kbd>
                              </span>
                            ))}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))}
          </div>
          <div className={styles.footer}>
            <span className={styles.footerHint}>
              按 <kbd className={`${styles.kbd} ${styles.footerKbd}`}>Esc</kbd> 关闭
            </span>
            <span className={styles.footerHint}>
              <kbd className={`${styles.kbd} ${styles.footerKbd}`}>?</kbd> 随时唤起
            </span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

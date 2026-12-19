"use client";

import { io } from "@site/effect";
import { useNavigate } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";

import type { ArchiveAtlasData } from "@/lib/archive-atlas-types";

import { AtlasMatrixSection, AtlasRulerSection, formatNumber } from "./archive-atlas-charts";
import styles from "./archive-atlas.module.css";

const OPEN_ATLAS_EVENT = "personal-site:open-atlas";

const tagCountSchema = Schema.Struct({
  count: Schema.Number,
  tag: Schema.String,
});

const atlasMonthSchema = Schema.Struct({
  aiNews: Schema.Number,
  curation: Schema.Number,
  design: Schema.Number,
  douyin: Schema.Number,
  month: Schema.String,
  prompts: Schema.Number,
  topTags: Schema.Array(tagCountSchema).pipe(Schema.mutable),
  total: Schema.Number,
});

const atlasDataSchema = Schema.Struct({
  matrix: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Number)),
  months: Schema.Array(atlasMonthSchema).pipe(Schema.mutable),
  range: Schema.Struct({
    from: Schema.String,
    to: Schema.String,
  }),
  topTags: Schema.Array(Schema.String).pipe(Schema.mutable),
  totals: Schema.Struct({
    aiNews: Schema.Number,
    all: Schema.Number,
    curation: Schema.Number,
    design: Schema.Number,
    douyin: Schema.Number,
    openSource: Schema.Number,
    prompts: Schema.Number,
  }),
});

let cachedAtlasData: ArchiveAtlasData | null = null;

export function openArchiveAtlas(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_ATLAS_EVENT));
}

export function ArchiveAtlasDrawer() {
  const navigate = useNavigate();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const skipRestoreFocusRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ArchiveAtlasData | null>(() => cachedAtlasData);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">(
    () => (cachedAtlasData ? "ready" : "idle"),
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    cachedAtlasData ? Math.max(0, cachedAtlasData.months.length - 1) : 0,
  );

  useEffect(() => {
    const onOpen = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !active.closest("[data-archive-atlas-dialog]")) {
        previousFocusRef.current = active;
      }
      if (cachedAtlasData !== null) {
        setData(cachedAtlasData);
        setStatus("ready");
      } else {
        setStatus("loading");
      }
      skipRestoreFocusRef.current = false;
      setOpen(true);
    };
    window.addEventListener(OPEN_ATLAS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ATLAS_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open || cachedAtlasData !== null) return;
    const controller = new AbortController();

    void Effect.runPromise(
      Effect.gen(function* () {
        const response = yield* io("archive-atlas.fetch", (signal) =>
          fetch("/api/atlas", {
            signal: AbortSignal.any([signal, controller.signal]),
          }),
        );
        if (!response.ok) {
          return yield* Effect.fail(new Error(`归档年鉴请求失败（${response.status}）`));
        }
        const raw: unknown = yield* io("archive-atlas.json", () => response.json());
        return yield* Schema.decodeUnknownEffect(atlasDataSchema)(raw);
      }),
      { signal: controller.signal },
    ).then(
      (decoded: ArchiveAtlasData) => {
        if (controller.signal.aborted) return;
        cachedAtlasData = decoded;
        setData(decoded);
        setActiveIndex(Math.max(0, decoded.months.length - 1));
        setStatus("ready");
      },
      () => {
        if (controller.signal.aborted) return;
        setStatus("error");
      },
    );

    return () => {
      controller.abort();
    };
  }, [open, reloadToken]);

  const safeActiveIndex = data && data.months.length > 0 ? Math.min(activeIndex, data.months.length - 1) : 0;
  const activeMonth = data?.months[safeActiveIndex] ?? null;

  const navigateToMonth = useCallback(
    (month: string) => {
      skipRestoreFocusRef.current = true;
      setOpen(false);
      void navigate({ href: `/curation?month=${encodeURIComponent(month)}` });
    },
    [navigate],
  );

  const navigateToTagMonth = useCallback(
    (tag: string, month: string) => {
      skipRestoreFocusRef.current = true;
      setOpen(false);
      void navigate({ href: `/curation?tag=${encodeURIComponent(tag)}&month=${encodeURIComponent(month)}` });
    },
    [navigate],
  );

  const summaryItems = data
    ? [
        { label: "总量", value: data.totals.all },
        { label: "每日关注", value: data.totals.curation },
        { label: "设计", value: data.totals.design },
        { label: "提示词", value: data.totals.prompts },
        { label: "抖音", value: data.totals.douyin },
        { label: "每日动态", value: data.totals.aiNews },
        { label: "开源", value: data.totals.openSource },
      ]
    : [];

  return (
    <Dialog.Root modal onOpenChange={setOpen} open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          aria-modal="true"
          className={styles.panel}
          data-archive-atlas-dialog=""
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            closeButtonRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (skipRestoreFocusRef.current) return;
            const previous = previousFocusRef.current;
            if (previous?.isConnected) previous.focus();
          }}
        >
          <div className={styles.header}>
            <div className={styles.titleGroup}>
              <Dialog.Title className={styles.title}>归档年鉴</Dialog.Title>
              {data?.range.from && data.range.to ? (
                <span className={styles.rangeLabel}>
                  {data.range.from} — {data.range.to}
                </span>
              ) : null}
            </div>
            <Dialog.Description className="sr-only">
              按月份与主题统计的公开归档密度图谱，支持键盘切换月份并跳转筛选。
            </Dialog.Description>
            <Dialog.Close
              aria-label="关闭归档年鉴"
              className={styles.closeButton}
              ref={closeButtonRef}
              type="button"
            >
              <X aria-hidden="true" size={18} strokeWidth={1.75} />
            </Dialog.Close>
          </div>

          <div className={styles.body}>
            {status === "loading" && !data ? (
              <div className={styles.stateBlock} role="status">
                <p className={styles.stateText}>正在汇总归档密度…</p>
              </div>
            ) : status === "error" && !data ? (
              <div className={styles.stateBlock} role="alert">
                <p className={styles.stateText}>暂时无法读取归档年鉴，请重试。</p>
                <button
                  className={styles.retryButton}
                  onClick={() => {
                    setStatus("loading");
                    setReloadToken((token) => token + 1);
                  }}
                  type="button"
                >
                  重新加载
                </button>
              </div>
            ) : data ? (
              <>
                <dl aria-label="归档总量汇总" className={styles.totals}>
                  {summaryItems.map((item) => (
                    <div className={styles.totalItem} key={item.label}>
                      <dt className={styles.totalLabel}>{item.label}</dt>
                      <dd className={styles.totalValue}>{formatNumber(item.value)}</dd>
                    </div>
                  ))}
                </dl>

                <AtlasRulerSection
                  activeIndex={safeActiveIndex}
                  activeMonth={activeMonth}
                  months={data.months}
                  onActiveIndexChange={setActiveIndex}
                  onSelectMonth={navigateToMonth}
                />

                <AtlasMatrixSection
                  activeMonth={activeMonth?.month ?? null}
                  matrix={data.matrix}
                  months={data.months}
                  onActiveIndexChange={setActiveIndex}
                  onSelectTagMonth={navigateToTagMonth}
                  topTags={data.topTags}
                />
              </>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

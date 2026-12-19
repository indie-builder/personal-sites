"use client";

import { Schema } from "effect";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, SyntheticEvent } from "react";
import styles from "./media-lightbox.module.css";

export type LightboxImageItem = {
  url: string;
  alt: string;
  width?: number | null;
  height?: number | null;
};

type ZoomMode = "fit" | "1x" | "2x";

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  target: HTMLDivElement;
};

const LIGHTBOX_OPEN_EVENT = "personal-site:open-lightbox";
const ZOOM_MODES: readonly ZoomMode[] = ["fit", "1x", "2x"];
const ZOOM_LABELS: Record<ZoomMode, string> = {
  fit: "适应",
  "1x": "1:1",
  "2x": "2×",
};

const lightboxImageItemSchema: Schema.Codec<LightboxImageItem> = Schema.Struct({
  url: Schema.String,
  alt: Schema.String,
  width: Schema.optional(Schema.NullOr(Schema.Number)),
  height: Schema.optional(Schema.NullOr(Schema.Number)),
});

const lightboxOpenDetailSchema = Schema.Struct({
  items: Schema.Array(lightboxImageItemSchema),
  initialIndex: Schema.optional(Schema.Number),
});

function clampIndex(index: number, length: number): number {
  if (length <= 0 || !Number.isFinite(index)) return 0;
  return Math.min(Math.max(Math.trunc(index), 0), length - 1);
}

function positiveSize(width?: number | null, height?: number | null): { width: number; height: number } | null {
  if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) {
    return { width, height };
  }
  return null;
}

export function openMediaLightbox(items: readonly LightboxImageItem[], initialIndex?: number): void {
  if (typeof window === "undefined" || items.length === 0) return;
  window.dispatchEvent(new CustomEvent(LIGHTBOX_OPEN_EVENT, {
    detail: { items, initialIndex: initialIndex ?? 0 },
  }));
}

export function isPlainPrimaryClick(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function MediaLightbox() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<readonly LightboxImageItem[]>([]);
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState<ZoomMode>("fit");
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ url: string; width: number; height: number } | null>(null);

  const openRef = useRef(false);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<DragState | null>(null);

  const safeIndex = clampIndex(index, items.length);
  const currentItem = open ? items[safeIndex] : undefined;
  const fallbackSize = currentItem ? positiveSize(currentItem.width, currentItem.height) : null;
  const displaySize = currentItem && naturalSize?.url === currentItem.url
    ? { width: naturalSize.width, height: naturalSize.height }
    : fallbackSize;

  const releaseDrag = useCallback((pointerId?: number) => {
    const active = dragRef.current;
    if (!active) return;
    if (pointerId !== undefined && active.pointerId !== pointerId) return;
    dragRef.current = null;
    if (active.target.hasPointerCapture?.(active.pointerId)) {
      active.target.releasePointerCapture?.(active.pointerId);
    }
    setDragging(false);
  }, []);

  const resetView = useCallback(() => {
    releaseDrag();
    setZoom("fit");
    setPan({ x: 0, y: 0 });
  }, [releaseDrag]);

  const closeLightbox = useCallback(() => {
    releaseDrag();
    openRef.current = false;
    setOpen(false);
    setZoom("fit");
    setPan({ x: 0, y: 0 });
  }, [releaseDrag]);

  const stepImage = useCallback((delta: -1 | 1) => {
    setIndex((current) => {
      if (items.length <= 1) return current;
      return (clampIndex(current, items.length) + delta + items.length) % items.length;
    });
    resetView();
  }, [items.length, resetView]);

  const applyZoom = useCallback((nextZoom: ZoomMode) => {
    releaseDrag();
    setZoom(nextZoom);
    setPan({ x: 0, y: 0 });
  }, [releaseDrag]);

  const cycleZoom = useCallback(() => {
    const next = ZOOM_MODES[(ZOOM_MODES.indexOf(zoom) + 1) % ZOOM_MODES.length] ?? "fit";
    applyZoom(next);
  }, [applyZoom, zoom]);

  const stepZoom = useCallback((delta: -1 | 1) => {
    const currentIndex = ZOOM_MODES.indexOf(zoom);
    const nextIndex = Math.min(Math.max(currentIndex + delta, 0), ZOOM_MODES.length - 1);
    const next = ZOOM_MODES[nextIndex] ?? "fit";
    if (next !== zoom) applyZoom(next);
  }, [applyZoom, zoom]);

  useEffect(() => {
    const handleOpen = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      if (!Schema.is(lightboxOpenDetailSchema)(event.detail)) return;
      if (event.detail.items.length === 0) return;
      if (!openRef.current) {
        lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      openRef.current = true;
      releaseDrag();
      setItems(event.detail.items);
      setIndex(clampIndex(event.detail.initialIndex ?? 0, event.detail.items.length));
      setZoom("fit");
      setPan({ x: 0, y: 0 });
      setOpen(true);
    };
    window.addEventListener(LIGHTBOX_OPEN_EVENT, handleOpen);
    return () => window.removeEventListener(LIGHTBOX_OPEN_EVENT, handleOpen);
  }, [releaseDrag]);

  useEffect(() => () => releaseDrag(), [releaseDrag]);

  useEffect(() => {
    if (!currentItem) return;
    const img = imageRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize((current) => (
        current?.url === currentItem.url && current.width === img.naturalWidth && current.height === img.naturalHeight
          ? current
          : { url: currentItem.url, width: img.naturalWidth, height: img.naturalHeight }
      ));
    }
  }, [currentItem]);

  function handleImageLoad(event: SyntheticEvent<HTMLImageElement>) {
    if (!currentItem) return;
    const img = event.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ url: currentItem.url, width: img.naturalWidth, height: img.naturalHeight });
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    switch (event.key) {
      case "ArrowLeft":
        if (items.length > 1) {
          event.preventDefault();
          stepImage(-1);
        }
        break;
      case "ArrowRight":
        if (items.length > 1) {
          event.preventDefault();
          stepImage(1);
        }
        break;
      case "+":
      case "=":
        event.preventDefault();
        stepZoom(1);
        break;
      case "-":
      case "_":
        event.preventDefault();
        stepZoom(-1);
        break;
      case "0":
        event.preventDefault();
        applyZoom("fit");
        break;
      default:
        break;
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (zoom === "fit") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (dragRef.current) return;
    const target = event.currentTarget;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
      target,
    };
    target.setPointerCapture?.(event.pointerId);
    setDragging(true);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const nextX = active.originX + (event.clientX - active.startX);
    const nextY = active.originY + (event.clientY - active.startY);
    const stage = stageRef.current;
    const img = imageRef.current;
    if (!stage || !img) {
      setPan({ x: nextX, y: nextY });
      return;
    }
    const multiplier = zoom === "2x" ? 2 : 1;
    const renderedWidth = displaySize ? displaySize.width * multiplier : img.offsetWidth * multiplier;
    const renderedHeight = displaySize ? displaySize.height * multiplier : img.offsetHeight * multiplier;
    const maxX = Math.max(0, (renderedWidth - stage.clientWidth) / 2);
    const maxY = Math.max(0, (renderedHeight - stage.clientHeight) / 2);
    setPan({
      x: Math.min(Math.max(nextX, -maxX), maxX),
      y: Math.min(Math.max(nextY, -maxY), maxY),
    });
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    releaseDrag(event.pointerId);
  }

  const multiplier = zoom === "2x" ? 2 : 1;
  const imageStyle: CSSProperties | undefined = zoom === "fit"
    ? undefined
    : displaySize
      ? {
          width: `${displaySize.width * multiplier}px`,
          height: `${displaySize.height * multiplier}px`,
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0)`,
        }
      : {
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0)${multiplier === 2 ? " scale(2)" : ""}`,
        };

  const hasMultiple = items.length > 1;
  const caption = currentItem?.alt.trim() ?? "";

  return (
    <Dialog.Root
      modal
      open={open && Boolean(currentItem)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeLightbox();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          aria-modal={true}
          className={styles.content}
          onKeyDown={handleKeyDown}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            closeButtonRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = lastFocusedRef.current;
            lastFocusedRef.current = null;
            if (target && target.isConnected) target.focus({ preventScroll: true });
          }}
        >
          <Dialog.Title className="sr-only">图片预览</Dialog.Title>
          <Dialog.Description className="sr-only">
            {caption || "查看原始图片，使用左右方向键切换，加减号缩放，0 重置适应，Esc 关闭。"}
          </Dialog.Description>
          {currentItem ? (
            <>
              <div className={styles.topBar}>
                <div className={styles.meta}>
                  <span className={styles.counter} aria-live="polite" aria-atomic="true">
                    <span aria-hidden="true">{`${safeIndex + 1} / ${items.length}`}</span>
                    <span className="sr-only">{`第 ${safeIndex + 1} 张，共 ${items.length} 张`}</span>
                  </span>
                  {displaySize ? (
                    <span className={styles.dimensions}>{`${displaySize.width} × ${displaySize.height}`}</span>
                  ) : null}
                </div>
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={`${styles.control}${zoom !== "fit" ? ` ${styles.controlActive}` : ""}`}
                    aria-label={`切换缩放，当前为${ZOOM_LABELS[zoom]}`}
                    onClick={cycleZoom}
                  >
                    {ZOOM_LABELS[zoom]}
                  </button>
                  <a
                    className={styles.control}
                    href={currentItem.url}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    原图
                  </a>
                  <button
                    ref={closeButtonRef}
                    type="button"
                    className={`${styles.control} ${styles.closeButton}`}
                    aria-label="关闭图片预览"
                    onClick={closeLightbox}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className={styles.stageShell}>
                <div
                  ref={stageRef}
                  className={`${styles.stage}${zoom !== "fit" ? ` ${styles.stageZoomed}` : ""}${dragging ? ` ${styles.stageDragging}` : ""}`}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerEnd}
                  onPointerCancel={handlePointerEnd}
                  onLostPointerCapture={handlePointerEnd}
                  onDragStart={(event) => event.preventDefault()}
                  onDoubleClick={(event) => {
                    if (event.target === imageRef.current) applyZoom(zoom === "fit" ? "1x" : "fit");
                  }}
                >
                  <img
                    ref={imageRef}
                    key={`${safeIndex}:${currentItem.url}`}
                    src={currentItem.url}
                    alt={currentItem.alt}
                    width={displaySize?.width}
                    height={displaySize?.height}
                    style={imageStyle}
                    className={`${styles.image}${zoom !== "fit" ? ` ${styles.imageZoomed}` : ""}`}
                    draggable={false}
                    onLoad={handleImageLoad}
                  />
                </div>

                {hasMultiple ? (
                  <>
                    <button
                      type="button"
                      className={`${styles.navButton} ${styles.navPrev}`}
                      aria-label="上一张图片"
                      onClick={() => stepImage(-1)}
                    >
                      <ChevronLeft size={20} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`${styles.navButton} ${styles.navNext}`}
                      aria-label="下一张图片"
                      onClick={() => stepImage(1)}
                    >
                      <ChevronRight size={20} aria-hidden="true" />
                    </button>
                  </>
                ) : null}
              </div>

              {caption ? (
                <div className={styles.bottomBar}>
                  <p className={styles.caption}>{caption}</p>
                </div>
              ) : null}
            </>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

"use client";

import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";
import { openReadingShelf } from "./reading-shelf-drawer";
import { openSiteSearch } from "./site-search-palette";

const OPEN_SHORTCUTS_EVENT = "personal-site:open-shortcuts";
const TOGGLE_READING_MODE_EVENT = "personal-site:toggle-reading-mode";
const SECTION_HREFS = ["/ai-news", "/curation", "/prompts", "/design", "/douyin", "/open-source"] as const;
const ACTIVE_ATTR = "data-kb-active";

export function openKeyboardShortcuts(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT));
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

function clearActiveStreamItem() {
  const active = document.querySelector<HTMLElement>(`.curation-home__feed [${ACTIVE_ATTR}="true"]`);
  if (active) delete active.dataset.kbActive;
}

function getVisibleStreamItems(feed: Element): HTMLElement[] {
  return Array.from(feed.querySelectorAll<HTMLElement>("[data-stream-item]")).filter(
    (element) => !element.hidden && element.getAttribute("aria-hidden") !== "true" && (element.checkVisibility?.() ?? true),
  );
}

function resolveSectionIndex(pathname: string): number {
  if (pathname === "/") return 0;
  return SECTION_HREFS.findIndex((href) => pathname === href || pathname.startsWith(`${href}/`));
}

export function KeyboardNavigation() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    clearActiveStreamItem();
  }, [pathname]);

  useEffect(() => {
    const onOpenShortcuts = () => setShortcutsOpen(true);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    return () => {
      window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    };
  }, []);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(".curation-home__feed [data-stream-item]")) {
        clearActiveStreamItem();
      }
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setShortcutsOpen(false);
        openSiteSearch();
        return;
      }

      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      if (event.key === "?" && shortcutsOpen) {
        event.preventDefault();
        setShortcutsOpen(false);
        return;
      }

      if (
        document.querySelector('[role="dialog"][data-state="open"]')
        || (event.target instanceof Element && event.target.closest('[role="dialog"]'))
      ) {
        return;
      }

      if (event.key === "/") {
        event.preventDefault();
        openSiteSearch();
        return;
      }

      if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      if (event.shiftKey) return;

      const lowerKey = event.key.toLowerCase();

      if (lowerKey === "f") {
        window.dispatchEvent(new CustomEvent(TOGGLE_READING_MODE_EVENT));
        return;
      }

      if (lowerKey === "s") {
        openReadingShelf();
        return;
      }

      const feed = document.querySelector(".curation-home__feed");
      if (feed) {
        if (lowerKey === "j" || lowerKey === "k") {
          const items = getVisibleStreamItems(feed);
          if (items.length === 0) return;
          event.preventDefault();
          const currentIndex = items.findIndex((item) => item.dataset.kbActive === "true");
          const nextIndex = lowerKey === "j"
            ? (currentIndex === -1 ? 0 : Math.min(currentIndex + 1, items.length - 1))
            : (currentIndex === -1 ? 0 : Math.max(currentIndex - 1, 0));
          const current = currentIndex === -1 ? null : items[currentIndex];
          const next = items[nextIndex];
          if (current && current !== next) delete current.dataset.kbActive;
          next.dataset.kbActive = "true";
          const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          next.scrollIntoView({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
          return;
        }

        if (event.key === "Enter") {
          if (event.target instanceof Element && event.target.closest('a, button, [role="button"], [role="menuitem"]')) {
            return;
          }
          const active = feed.querySelector<HTMLElement>(`[${ACTIVE_ATTR}="true"]`);
          if (!active) return;
          event.preventDefault();
          const target = active.querySelector<HTMLAnchorElement>("a[href]") ?? active;
          target.click();
          return;
        }

        if (event.key === "[" || event.key === "]") {
          const currentIndex = resolveSectionIndex(pathname);
          if (currentIndex === -1) return;
          event.preventDefault();
          const delta = event.key === "]" ? 1 : -1;
          const nextIndex = (currentIndex + delta + SECTION_HREFS.length) % SECTION_HREFS.length;
          void navigate({ to: SECTION_HREFS[nextIndex] });
          return;
        }
      }

      if (document.querySelector(".curation-detail__article")) {
        if (event.key === "ArrowLeft") {
          const newer = document.querySelector<HTMLElement>('[data-neighbor="newer"], .curation-detail__neighbors a[data-dir="newer"]');
          if (!newer) return;
          event.preventDefault();
          newer.click();
          return;
        }

        if (event.key === "ArrowRight") {
          const older = document.querySelector<HTMLElement>('[data-neighbor="older"], .curation-detail__neighbors a[data-dir="older"]');
          if (!older) return;
          event.preventDefault();
          older.click();
          return;
        }

        if (event.key === "Escape") {
          const back = document.querySelector<HTMLElement>(".curation-detail__back a");
          if (!back) return;
          event.preventDefault();
          back.click();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [navigate, pathname, shortcutsOpen]);

  return <KeyboardShortcutsDialog onOpenChange={setShortcutsOpen} open={shortcutsOpen} />;
}

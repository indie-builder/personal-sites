"use client";

import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { ArrowUpRight, Clock, Compass, CornerDownLeft, Search, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { openAskWithContext } from "@/components/ask-bridge";
import type { SiteSectionHref } from "@/components/site-section-navigation";
import {
  SITE_SEARCH_SCOPE_LABELS,
  SITE_SEARCH_SCOPES,
  type SiteSearchHit,
  type SiteSearchResponse,
  type SiteSearchScope,
} from "@/lib/site-search-types";

import {
  appendSearchHistory,
  buildHighlightPattern,
  buildHitMetaParts,
  clearSearchHistoryStorage,
  fetchSiteSearch,
  formatSearchStatusLabel,
  isImeComposing,
  OPEN_ATLAS_EVENT,
  OPEN_SEARCH_EVENT,
  QUICK_SECTIONS,
  readOpenQuery,
  readSearchHistory,
  SEARCH_DEBOUNCE_MS,
  splitHighlightParts,
  type SiteSearchStatus,
} from "./site-search-helpers";
import styles from "./site-search-palette.module.css";

export function openSiteSearch(initialQuery?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT, { detail: { query: initialQuery } }));
}

function renderHighlighted(text: string, pattern: RegExp | null): ReactNode {
  const parts = splitHighlightParts(text, pattern);
  if (!parts) return text;
  return parts.map((part, index) => (
    index % 2 === 1
      ? <mark className={styles.highlight} key={index}>{part}</mark>
      : part
  ));
}

export function SiteSearchPalette() {
  const navigate = useNavigate();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const selectAllOnFocusRef = useRef(false);
  const skipRestoreFocusRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SiteSearchScope>("all");
  const [status, setStatus] = useState<SiteSearchStatus>("idle");
  const [response, setResponse] = useState<SiteSearchResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [history, setHistory] = useState<string[]>([]);

  const trimmedQuery = query.trim();
  const hits = useMemo(() => (trimmedQuery.length > 0 ? response?.items ?? [] : []), [response, trimmedQuery.length]);
  const hasResults = hits.length > 0;
  const safeActiveIndex = hasResults ? Math.min(activeIndex, hits.length - 1) : 0;
  const highlightPattern = useMemo(() => buildHighlightPattern(trimmedQuery), [trimmedQuery]);

  const recordQuery = useCallback((value: string) => {
    setHistory((current) => appendSearchHistory(current, value));
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    clearSearchHistoryStorage();
    inputRef.current?.focus();
  }, []);

  const closeForHandoff = useCallback(() => {
    skipRestoreFocusRef.current = true;
    setOpen(false);
  }, []);

  const updateQuery = useCallback((nextQuery: string) => {
    setQuery(nextQuery);
    setActiveIndex(0);
    setErrorMessage(null);
    if (nextQuery.trim().length === 0) {
      setStatus("idle");
      setResponse(null);
    } else {
      setStatus("loading");
    }
  }, []);

  const updateScope = useCallback((nextScope: SiteSearchScope) => {
    setScope(nextScope);
    setActiveIndex(0);
    setErrorMessage(null);
    if (query.trim().length > 0) {
      setStatus("loading");
    }
  }, [query]);

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !active.closest("[data-site-search-dialog]")) {
        previousFocusRef.current = active;
      }
      skipRestoreFocusRef.current = false;
      setHistory(readSearchHistory());
      const incomingQuery = readOpenQuery(event);
      if (incomingQuery !== undefined) {
        selectAllOnFocusRef.current = false;
        setScope("all");
        updateQuery(incomingQuery);
      } else {
        selectAllOnFocusRef.current = true;
      }
      setActiveIndex(0);
      setOpen(true);
    };
    window.addEventListener(OPEN_SEARCH_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_SEARCH_EVENT, handleOpen);
  }, [updateQuery]);

  useEffect(() => {
    if (!open || trimmedQuery.length === 0) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void Effect.runPromise(fetchSiteSearch(trimmedQuery, scope, controller.signal), {
        signal: controller.signal,
      }).then(
        (decoded: SiteSearchResponse) => {
          if (controller.signal.aborted) return;
          setResponse(decoded);
          setErrorMessage(null);
          setStatus("ready");
          setActiveIndex(0);
        },
        () => {
          if (controller.signal.aborted) return;
          setResponse(null);
          setErrorMessage("搜索暂时不可用，请稍后重试。");
          setStatus("error");
        },
      );
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, scope, trimmedQuery]);

  useEffect(() => {
    if (!open || !hasResults) return;
    const target = optionRefs.current[safeActiveIndex];
    if (!target) return;
    target.scrollIntoView({ block: "nearest", behavior: "auto" });
  }, [hasResults, open, safeActiveIndex]);

  const handleSelectHit = useCallback((hit: SiteSearchHit) => {
    recordQuery(trimmedQuery);
    closeForHandoff();
    void navigate({ href: hit.href });
  }, [closeForHandoff, navigate, recordQuery, trimmedQuery]);

  const handleNavigateSection = useCallback((href: SiteSectionHref) => {
    closeForHandoff();
    void navigate({ to: href });
  }, [closeForHandoff, navigate]);

  const handleOpenAtlas = useCallback(() => {
    closeForHandoff();
    window.dispatchEvent(new CustomEvent(OPEN_ATLAS_EVENT));
  }, [closeForHandoff]);

  const handleAskHandoff = useCallback(() => {
    if (trimmedQuery.length === 0) return;
    recordQuery(trimmedQuery);
    closeForHandoff();
    openAskWithContext({ question: trimmedQuery, autoSubmit: true });
  }, [closeForHandoff, recordQuery, trimmedQuery]);

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && trimmedQuery.length > 0) {
      event.preventDefault();
      handleAskHandoff();
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "ArrowDown" && hits.length > 0) {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % hits.length);
      return;
    }
    if (event.key === "ArrowUp" && hits.length > 0) {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + hits.length) % hits.length);
      return;
    }
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && trimmedQuery.length > 0) {
      const target = hits[safeActiveIndex];
      if (target) {
        event.preventDefault();
        handleSelectHit(target);
      }
    }
  };

  const statusLabel = formatSearchStatusLabel({ trimmedQuery, status, errorMessage, response });

  const activeDescendant = hasResults ? `${listboxId}-option-${safeActiveIndex}` : undefined;

  return (
    <Dialog.Root
      modal
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          aria-modal
          className={styles.content}
          data-site-search-dialog=""
          onKeyDown={handleDialogKeyDown}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const input = inputRef.current;
            if (!input) return;
            input.focus();
            if (selectAllOnFocusRef.current && input.value.length > 0) {
              input.select();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (skipRestoreFocusRef.current) return;
            const previous = previousFocusRef.current;
            if (previous?.isConnected) {
              previous.focus();
            }
          }}
        >
          <Dialog.Title className="sr-only">站内搜索</Dialog.Title>
          <Dialog.Description className="sr-only">
            按关键词和版块检索每日动态、每日关注、提示词、设计收藏、抖音收藏与开源关注。
          </Dialog.Description>

          <div className={styles.inputRow}>
            <Search aria-hidden="true" className={styles.searchIcon} size={16} strokeWidth={1.75} />
            <input
              aria-activedescendant={activeDescendant}
              aria-autocomplete="list"
              aria-controls={hasResults ? listboxId : undefined}
              aria-expanded={open && hasResults}
              aria-label="搜索全站内容"
              autoComplete="off"
              className={styles.input}
              onChange={(event) => updateQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="搜索动态、剪报、提示词、设计、抖音、开源…"
              ref={inputRef}
              role="combobox"
              spellCheck={false}
              type="search"
              value={query}
            />
            {query.length > 0 ? (
              <button
                aria-label="清空关键词"
                className={styles.clearButton}
                onClick={() => {
                  updateQuery("");
                  inputRef.current?.focus();
                }}
                type="button"
              >
                清空
              </button>
            ) : null}
            <button
              aria-label="关闭搜索"
              className={styles.iconButton}
              onClick={() => setOpen(false)}
              type="button"
            >
              <X aria-hidden="true" size={18} strokeWidth={1.75} />
            </button>
          </div>

          <div aria-label="搜索范围" className={styles.scopes} role="group">
            {SITE_SEARCH_SCOPES.map((item) => (
              <button
                aria-pressed={scope === item}
                className={styles.scopeButton}
                key={item}
                onClick={() => updateScope(item)}
                type="button"
              >
                {SITE_SEARCH_SCOPE_LABELS[item]}
              </button>
            ))}
          </div>

          <div className={styles.body}>
            {trimmedQuery.length > 0 ? (
              <>
                <div className={styles.statusBar}>
                  <p
                    aria-live="polite"
                    className={status === "error" ? `${styles.statusText} ${styles.statusError}` : styles.statusText}
                    role="status"
                  >
                    {statusLabel}
                  </p>
                </div>

                {hits.length > 0 ? (
                  <div
                    aria-label="搜索结果"
                    className={styles.results}
                    data-stale={status === "loading" ? "true" : undefined}
                    id={listboxId}
                    role="listbox"
                  >
                    {hits.map((hit, index) => {
                      const metaParts = buildHitMetaParts(hit);
                      return (
                        <button
                          aria-selected={index === safeActiveIndex}
                          className={styles.hit}
                          id={`${listboxId}-option-${index}`}
                          key={`${hit.scope}:${hit.id}`}
                          onClick={() => handleSelectHit(hit)}
                          onMouseEnter={() => setActiveIndex(index)}
                          ref={(node) => {
                            optionRefs.current[index] = node;
                          }}
                          role="option"
                          type="button"
                        >
                          <div className={styles.hitHeader}>
                            <span className={styles.hitTitle}>{renderHighlighted(hit.title, highlightPattern)}</span>
                            <span className={styles.hitScope}>{SITE_SEARCH_SCOPE_LABELS[hit.scope]}</span>
                          </div>
                          {hit.snippet ? (
                            <p className={styles.hitSnippet}>{renderHighlighted(hit.snippet, highlightPattern)}</p>
                          ) : null}
                          {metaParts.length > 0 ? (
                            <div className={styles.hitMeta}>
                              {metaParts.map((part, metaIndex) => (
                                <span key={metaIndex}>{part}</span>
                              ))}
                            </div>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : status === "ready" ? (
                  <div className={styles.emptyBlock}>
                    <p>换一个关键词或切换到「全部」范围，也可以直接按 ⌘↵ 把这个问题交给问一问。</p>
                  </div>
                ) : null}
              </>
            ) : (
              <div className={styles.idleSections}>
                {history.length > 0 ? (
                  <div className={styles.group}>
                    <div className={styles.groupHeader}>
                      <p className={styles.groupTitle}>最近搜索</p>
                      <button className={styles.groupAction} onClick={clearHistory} type="button">
                        清空
                      </button>
                    </div>
                    {history.map((item) => (
                      <button
                        className={styles.listButton}
                        key={item}
                        onClick={() => {
                          updateQuery(item);
                          inputRef.current?.focus();
                        }}
                        type="button"
                      >
                        <span className={styles.listButtonLead}>
                          <Clock aria-hidden="true" className={styles.listButtonIcon} size={14} strokeWidth={1.75} />
                          {item}
                        </span>
                        <span className={styles.listButtonMeta}>搜索</span>
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className={styles.group}>
                  <div className={styles.groupHeader}>
                    <p className={styles.groupTitle}>前往版块</p>
                  </div>
                  <div className={styles.sectionGrid}>
                    {QUICK_SECTIONS.map((section) => (
                      <button
                        className={styles.listButton}
                        key={section.href}
                        onClick={() => handleNavigateSection(section.href)}
                        type="button"
                      >
                        <span className={styles.listButtonLead}>{section.label}</span>
                        <span className={styles.listButtonMeta}>
                          {section.meta}
                          <ArrowUpRight
                            aria-hidden="true"
                            className={styles.listButtonIcon}
                            size={13}
                            strokeWidth={1.75}
                          />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.group}>
                  <button className={styles.listButton} onClick={handleOpenAtlas} type="button">
                    <span className={styles.listButtonLead}>
                      <Compass aria-hidden="true" className={styles.listButtonIcon} size={15} strokeWidth={1.75} />
                      打开归档年鉴
                    </span>
                    <span className={styles.listButtonMeta}>按时间浏览</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className={styles.footer}>
            {trimmedQuery.length > 0 ? (
              <button className={styles.askHandoff} onClick={handleAskHandoff} type="button">
                <span className={styles.askHandoffLabel}>
                  <CornerDownLeft aria-hidden="true" size={14} strokeWidth={1.75} />
                  <span>把「{trimmedQuery}」交给问一问</span>
                </span>
                <span className={`${styles.footerRight} ${styles.footerKbd}`}>
                  <kbd className={styles.kbd}>⌘↵</kbd>
                </span>
              </button>
            ) : (
              <>
                <div className={styles.hints}>
                  <span className={styles.hint}><kbd className={styles.kbd}>↑↓</kbd> 选择</span>
                  <span className={styles.hint}><kbd className={styles.kbd}>↵</kbd> 打开</span>
                  <span className={styles.hint}><kbd className={styles.kbd}>⌘↵</kbd> 问一问</span>
                  <span className={styles.hint}><kbd className={styles.kbd}>ESC</kbd> 关闭</span>
                </div>
                <span className={styles.footerRight}>全站检索</span>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

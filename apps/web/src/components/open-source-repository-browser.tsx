"use client";

import { Effect } from "effect";
import { io } from "@site/effect";

import {
  Check,
  Copy,
  ExternalLink,
  LoaderCircle,
  MessageSquareText,
} from "lucide-react";
import { useHasMounted } from "@/components/use-mounted";
import { m, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { openAskWithContext } from "@/components/ask-bridge";
import {
  RepositoryTreePane,
  createLineSelection,
  formatAskLabel,
  formatCopyLiveMessage,
  formatLineSelectionSuffix,
  formatRepositoryHash,
  getAncestorDirectories,
  hasRepositoryBlobPath,
  parseRepositoryHash,
  replaceRepositoryHash,
  type CopyFeedback,
  type LineSelection,
} from "@/components/open-source-repository-tree";
import styles from "@/components/open-source.module.css";
import type { GitHubRepositoryTreeEntry } from "@/lib/github-repository-browser";

type RepositoryTreeResponse = {
  branch: string;
  entries: GitHubRepositoryTreeEntry[];
  repository: string;
  repositoryUrl: string;
  truncated: boolean;
};

type RepositoryFileResponse = {
  binary: boolean;
  branch: string;
  content: string | null;
  fileUrl: string;
  path: string;
};

type OpenSourceRepositoryBrowserProps = {
  /** 面板当前是否可见；不可见时清掉入场武装，隐藏期间提交的响应不再武装，hidden 往返即时呈现。 */
  active: boolean;
  repository: string;
  repositoryUrl: string;
  slug: string;
};

const MotionLoaderCircle = m.create(LoaderCircle);

function RepositoryLoadingIcon() {
  const mounted = useHasMounted();
  const reduceMotion = useReducedMotion();
  const spinning = mounted && !reduceMotion;
  return (
    <MotionLoaderCircle
      animate={{ rotate: spinning ? [0, 360] : 0 }}
      aria-hidden="true"
      initial={false}
      transition={spinning ? { duration: 0.9, ease: "linear", repeat: Infinity } : { duration: 0 }}
    />
  );
}

function fetchRepositoryJson<T>(operation: "repository.tree" | "repository.file", url: string, fallbackError: string) {
  return io(operation, async (signal) => {
    const response = await fetch(url, { signal });
    const result = (await response.json()) as T & { error?: string };
    if (!response.ok) throw new Error(result.error ?? fallbackError);
    return result;
  });
}

export function OpenSourceRepositoryBrowser({ active, repository, repositoryUrl, slug }: OpenSourceRepositoryBrowserProps) {
  const reduceMotion = useReducedMotion();
  const [tree, setTree] = useState<RepositoryTreeResponse | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [file, setFile] = useState<RepositoryFileResponse | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [lineSelection, setLineSelection] = useState<LineSelection | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>("idle");
  // @starting-style 入场只武装在新响应提交的同一次渲染，且提交时面板可见；隐藏即解除，
  // 隐藏期间到达的响应丢弃入场资格，hidden 往返不重播。visible 与 armed 放同一份状态：
  // 提交回调用函数式更新读最新可见性，避开闭包里请求发起时的旧 active。
  const [entrance, setEntrance] = useState({ armed: false, visible: active });
  if (entrance.visible !== active) {
    setEntrance(active ? { armed: entrance.armed, visible: true } : { armed: false, visible: false });
  }

  const fileAbortRef = useRef<AbortController | null>(null);
  const codeContainerRef = useRef<HTMLPreElement | null>(null);
  const scrollTargetRef = useRef<{ line: number; path: string } | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const scrollToLine = useCallback(
    (line: number) => {
      const row = codeContainerRef.current?.querySelector<HTMLElement>(`[data-line="${line}"]`);
      if (!row) return;
      const reduced = Boolean(reduceMotion) || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      row.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "center" });
    },
    [reduceMotion],
  );

  const armEntranceIfVisible = () => {
    setEntrance((current) => (current.visible ? { ...current, armed: true } : current));
  };

  const resetCopyFeedback = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopyFeedback("idle");
  }, []);

  const expandPathAncestors = useCallback((path: string) => {
    const ancestors = getAncestorDirectories(path);
    if (ancestors.length === 0) return;
    setExpanded((current) => {
      if (ancestors.every((ancestor) => current.has(ancestor))) return current;
      const next = new Set(current);
      for (const ancestor of ancestors) next.add(ancestor);
      return next;
    });
  }, []);

  const openFile = useCallback(
    (path: string, options?: { scrollToSelection?: boolean; selection?: LineSelection | null; updateHash?: boolean }) => {
      const nextSelection = options?.selection ?? null;
      fileAbortRef.current?.abort();
      const controller = new AbortController();
      fileAbortRef.current = controller;

      expandPathAncestors(path);
      setSelectedPath(path);
      setFile(null);
      setFileError(null);
      setLineSelection(nextSelection);
      resetCopyFeedback();
      setLoadingFile(true);

      if (options?.scrollToSelection && nextSelection) {
        scrollTargetRef.current = { line: nextSelection.start, path };
      } else {
        scrollTargetRef.current = null;
      }

      if (options?.updateHash !== false) {
        replaceRepositoryHash(path, nextSelection);
      }

      void Effect.runPromise(
        fetchRepositoryJson<RepositoryFileResponse>(
          "repository.file",
          `/api/open-source/${encodeURIComponent(slug)}/repository/file?path=${encodeURIComponent(path)}`,
          "暂时无法读取原始文件。",
        ),
        { signal: controller.signal },
      )
        .then((result) => {
          if (controller.signal.aborted) return;
          setFile(result);
          if (result.binary) {
            setLineSelection(null);
            scrollTargetRef.current = null;
          }
          armEntranceIfVisible();
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setFileError(error instanceof Error ? error.message : "暂时无法读取原始文件。");
          scrollTargetRef.current = null;
          armEntranceIfVisible();
        })
        .finally(() => {
          if (controller.signal.aborted) return;
          fileAbortRef.current = null;
          setLoadingFile(false);
        });
    },
    [expandPathAncestors, resetCopyFeedback, slug],
  );

  useEffect(() => {
    const controller = new AbortController();
    void Effect.runPromise(
      fetchRepositoryJson<RepositoryTreeResponse>(
        "repository.tree",
        `/api/open-source/${encodeURIComponent(slug)}/repository/tree`,
        "暂时无法读取原始仓库结构。",
      ),
      { signal: controller.signal },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setTree(result);
        armEntranceIfVisible();

        const target = parseRepositoryHash(window.location.hash);
        if (!target || !hasRepositoryBlobPath(result.entries, target.path)) return;
        openFile(target.path, {
          scrollToSelection: target.lineSelection !== null,
          selection: target.lineSelection,
          updateHash: false,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setTreeError(error instanceof Error ? error.message : "暂时无法读取原始仓库结构。");
        armEntranceIfVisible();
      });
    return () => {
      controller.abort();
      fileAbortRef.current?.abort();
    };
  }, [openFile, slug]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!tree) return;
    const handleHashChange = () => {
      const target = parseRepositoryHash(window.location.hash);
      if (!target || !hasRepositoryBlobPath(tree.entries, target.path)) return;

      expandPathAncestors(target.path);
      if (file?.path === target.path) {
        if (file.binary) {
          setLineSelection(null);
          return;
        }
        setLineSelection(target.lineSelection);
        resetCopyFeedback();
        if (target.lineSelection) {
          scrollToLine(target.lineSelection.start);
        }
        return;
      }

      if (selectedPath === target.path && loadingFile) {
        setLineSelection(target.lineSelection);
        scrollTargetRef.current = target.lineSelection
          ? { line: target.lineSelection.start, path: target.path }
          : null;
        return;
      }

      openFile(target.path, {
        scrollToSelection: target.lineSelection !== null,
        selection: target.lineSelection,
        updateHash: false,
      });
    };

    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [expandPathAncestors, file, loadingFile, openFile, resetCopyFeedback, scrollToLine, selectedPath, tree]);

  useEffect(() => {
    const target = scrollTargetRef.current;
    if (!target || loadingFile || !file || file.binary || file.path !== target.path) return;
    scrollTargetRef.current = null;
    scrollToLine(target.line);
  }, [file, loadingFile, scrollToLine]);

  const toggleDirectory = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleLineClick = (lineNumber: number, shiftKey: boolean) => {
    if (!file || file.binary) return;
    const nextSelection = createLineSelection(
      shiftKey && lineSelection ? lineSelection.anchor : lineNumber,
      lineNumber,
    );
    setLineSelection(nextSelection);
    resetCopyFeedback();
    replaceRepositoryHash(file.path, nextSelection);
  };

  const handleCopyLineLink = () => {
    if (!file || !lineSelection) return;
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}${formatRepositoryHash(file.path, lineSelection)}`;
    const finish = (next: CopyFeedback) => {
      setCopyFeedback(next);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopyFeedback("idle");
      }, 2000);
    };

    if (!navigator.clipboard?.writeText) {
      finish("error");
      return;
    }

    void navigator.clipboard.writeText(url).then(
      () => finish("copied"),
      () => finish("error"),
    );
  };

  const lines = useMemo(() => {
    if (!file || file.binary || !file.content) return [];
    return file.content.replace(/\r?\n$/u, "").split(/\r?\n/u);
  }, [file]);

  const handleAsk = () => {
    if (!file || file.binary) return;
    const suffix = formatLineSelectionSuffix(lineSelection);
    const lineSuffix = suffix ? `#${suffix}` : "";
    const contextSnippet = lineSelection
      ? lines.slice(lineSelection.start - 1, lineSelection.end).join("\n").trim().slice(0, 480)
      : (file.content ?? "").trim().slice(0, 360);
    openAskWithContext({
      autoSubmit: false,
      contextLabel: `${repository} · ${file.path}${lineSuffix}`,
      contextSnippet,
      question: "",
      scope: "open-source",
    });
  };

  const copyLiveMessage = formatCopyLiveMessage(copyFeedback, lineSelection);

  return (
    <div className={styles.repositoryBrowser} data-entrance={entrance.armed ? "" : undefined}>
      <div className={styles.repositoryBrowserToolbar}>
        <div>
          <strong>{repository}</strong>
          {tree ? <span> · {tree.branch}</span> : null}
        </div>
        <a href={repositoryUrl} rel="noreferrer" target="_blank">
          在 GitHub 打开
          <ExternalLink aria-hidden="true" />
        </a>
      </div>
      {tree?.truncated ? (
        <p className={styles.repositoryBrowserNotice}>
          仓库文件较多，当前仅展示前 6,000 项；可在 GitHub 查看完整结构。
        </p>
      ) : null}
      {treeError ? <p className={styles.repositoryBrowserError} role="alert">{treeError}</p> : null}
      {!tree && !treeError ? (
        <p className={styles.repositoryBrowserLoading} role="status">
          <RepositoryLoadingIcon /> 正在读取原始仓库结构…
        </p>
      ) : null}
      {tree ? (
        <div className={styles.repositoryBrowserContent}>
          <RepositoryTreePane
            entries={tree.entries}
            expanded={expanded}
            onOpenFile={(path) => openFile(path)}
            onToggleDirectory={toggleDirectory}
            selectedPath={selectedPath}
          />
          <section aria-label="原始文件内容" className={styles.repositoryFilePane}>
            {loadingFile ? (
              <p className={styles.repositoryBrowserLoading} role="status">
                <RepositoryLoadingIcon /> 正在读取 {selectedPath}…
              </p>
            ) : null}
            {!loadingFile && fileError ? <p className={styles.repositoryBrowserError} role="alert">{fileError}</p> : null}
            {!loadingFile && !fileError && !file ? (
              <p className={styles.repositoryFileEmpty}>从左侧文件树选择一个文本文件查看原始内容。</p>
            ) : null}
            {!loadingFile && file ? (
              <>
                <div className={styles.repositoryFileHeader}>
                  <code title={file.path}>{file.path}</code>
                  <div className={styles.repositoryFileActions}>
                    {!file.binary && lineSelection ? (
                      <button
                        className={styles.repositoryFileAction}
                        onClick={handleCopyLineLink}
                        type="button"
                      >
                        {copyFeedback === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                        <span>{copyFeedback === "copied" ? "已复制" : copyFeedback === "error" ? "复制失败" : "复制行链"}</span>
                      </button>
                    ) : null}
                    {!file.binary ? (
                      <button
                        className={styles.repositoryFileAction}
                        onClick={handleAsk}
                        type="button"
                      >
                        <MessageSquareText aria-hidden="true" />
                        <span>{formatAskLabel(lineSelection)}</span>
                      </button>
                    ) : null}
                    <a href={file.fileUrl} rel="noreferrer" target="_blank">
                      在 GitHub 查看
                    </a>
                  </div>
                  <span aria-live="polite" className="sr-only">
                    {copyLiveMessage}
                  </span>
                </div>
                {file.binary ? (
                  <p className={styles.repositoryFileEmpty}>这是二进制文件，不能直接预览；可前往 GitHub 查看。</p>
                ) : lines.length === 0 ? (
                  <p className={styles.repositoryFileEmpty}>此文件为空。</p>
                ) : (
                  <pre aria-label={`${file.path} 源码`} className={styles.repositoryFileContent} ref={codeContainerRef} role="region">
                    <code className={styles.repositoryCode} data-wide-gutter={lines.length >= 10000 ? "" : undefined}>
                      {lines.map((line, index) => {
                        const lineNumber = index + 1;
                        const isSelected =
                          lineSelection !== null && lineNumber >= lineSelection.start && lineNumber <= lineSelection.end;
                        return (
                          <span
                            className={styles.repositoryCodeLine}
                            data-line={lineNumber}
                            data-selected={isSelected ? "" : undefined}
                            key={lineNumber}
                          >
                            <button
                              aria-label={`选择第 ${lineNumber} 行`}
                              aria-pressed={isSelected}
                              className={styles.repositoryLineNumber}
                              onClick={(event) => handleLineClick(lineNumber, event.shiftKey)}
                              type="button"
                            >
                              {lineNumber}
                            </button>
                            <span className={styles.repositoryLineText}>{line}</span>
                          </span>
                        );
                      })}
                    </code>
                  </pre>
                )}
              </>
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );
}

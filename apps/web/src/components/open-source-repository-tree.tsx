"use client";

import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  Search,
  X,
} from "lucide-react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { useMemo, useState } from "react";

import styles from "@/components/open-source.module.css";
import {
  buildGitHubRepositoryTree,
  normalizeGitHubPath,
  type GitHubRepositoryTreeEntry,
  type GitHubRepositoryTreeNode,
} from "@/lib/github-repository-browser";

export type LineSelection = {
  anchor: number;
  end: number;
  start: number;
};

export type CopyFeedback = "idle" | "copied" | "error";

const LINE_RANGE_PATTERN = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/u;

function formatFileSize(size?: number) {
  if (size === undefined) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function getAncestorDirectories(path: string) {
  const segments = path.split("/");
  const ancestors: string[] = [];
  let prefix = "";
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (!segment) continue;
    prefix = prefix ? `${prefix}/${segment}` : segment;
    ancestors.push(prefix);
  }
  return ancestors;
}

export function hasRepositoryBlobPath(entries: GitHubRepositoryTreeEntry[], normalizedPath: string) {
  return entries.some(
    (entry) => entry.type === "blob" && normalizeGitHubPath(entry.path) === normalizedPath,
  );
}

export function createLineSelection(anchor: number, focus: number): LineSelection {
  return {
    anchor,
    end: Math.max(anchor, focus),
    start: Math.min(anchor, focus),
  };
}

export function parseRepositoryHash(rawHash: string): { lineSelection: LineSelection | null; path: string } | null {
  const hash = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (!hash) return null;
  const params = new URLSearchParams(hash);
  const rawPath = params.get("file");
  if (!rawPath) return null;
  const normalizedPath = normalizeGitHubPath(rawPath);
  if (!normalizedPath) return null;

  let lineSelection: LineSelection | null = null;
  for (const segment of hash.split("&")) {
    const match = LINE_RANGE_PATTERN.exec(segment);
    if (!match) continue;
    const first = Number(match[1]);
    const second = match[2] ? Number(match[2]) : first;
    lineSelection = createLineSelection(first, second);
    break;
  }

  return { lineSelection, path: normalizedPath };
}

export function formatLineSelectionSuffix(selection: LineSelection | null) {
  if (!selection) return "";
  return selection.start === selection.end
    ? `L${selection.start}`
    : `L${selection.start}-L${selection.end}`;
}

export function formatRepositoryHash(path: string, selection: LineSelection | null) {
  const base = `#file=${encodeURIComponent(path)}`;
  const suffix = formatLineSelectionSuffix(selection);
  return suffix ? `${base}&${suffix}` : base;
}

export function replaceRepositoryHash(path: string, selection: LineSelection | null) {
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}${formatRepositoryHash(path, selection)}`,
  );
}

export function formatAskLabel(selection: LineSelection | null) {
  if (!selection) return "解读此文件";
  return selection.start === selection.end
    ? `解读第 ${selection.start} 行`
    : `解读第 ${selection.start}–${selection.end} 行`;
}

export function formatCopyLiveMessage(copyFeedback: CopyFeedback, selection: LineSelection | null) {
  if (copyFeedback === "copied" && selection) {
    return selection.start === selection.end
      ? `已复制第 ${selection.start} 行链接`
      : `已复制第 ${selection.start} 至 ${selection.end} 行链接`;
  }
  return copyFeedback === "error" ? "复制行链失败" : "";
}

function filterRepositoryTree(
  entries: GitHubRepositoryTreeEntry[],
  allNodes: GitHubRepositoryTreeNode[],
  normalizedQuery: string,
) {
  if (!normalizedQuery) {
    return { autoExpanded: new Set<string>(), matchCount: entries.length, visibleNodes: allNodes };
  }
  const matched = entries.filter(
    (entry) => entry.path.toLowerCase().includes(normalizedQuery) && normalizeGitHubPath(entry.path) !== null,
  );
  const parents = new Set<string>();
  for (const entry of matched) {
    for (const ancestor of getAncestorDirectories(entry.path)) {
      parents.add(ancestor);
    }
  }
  return {
    autoExpanded: parents,
    matchCount: matched.length,
    visibleNodes: buildGitHubRepositoryTree(matched),
  };
}

function RepositoryTreeRows({
  depth = 0,
  expanded,
  nodes,
  onOpenFile,
  onToggleDirectory,
  selectedPath,
}: {
  depth?: number;
  expanded: Set<string>;
  nodes: GitHubRepositoryTreeNode[];
  onOpenFile: (path: string) => void;
  onToggleDirectory: (path: string) => void;
  selectedPath: string | null;
}) {
  const reduceMotion = useReducedMotion();

  return (
    <ul className={styles.repositoryTree}>
      {nodes.map((node) => {
        const isDirectory = node.type === "tree";
        const isExpanded = expanded.has(node.path);
        return (
          <li key={node.path}>
            <button
              aria-current={!isDirectory && selectedPath === node.path ? "true" : undefined}
              aria-expanded={isDirectory ? isExpanded : undefined}
              className={styles.repositoryTreeItem}
              onClick={() => (isDirectory ? onToggleDirectory(node.path) : onOpenFile(node.path))}
              style={{ paddingLeft: `${0.7 + depth * 0.8}rem` }}
              type="button"
            >
              {isDirectory ? (
                isExpanded ? (
                  <ChevronDown aria-hidden="true" />
                ) : (
                  <ChevronRight aria-hidden="true" />
                )
              ) : (
                <FileCode2 aria-hidden="true" />
              )}
              {isDirectory ? isExpanded ? <FolderOpen aria-hidden="true" /> : <Folder aria-hidden="true" /> : null}
              <span>{node.name}</span>
              {!isDirectory && node.size !== undefined ? <small>{formatFileSize(node.size)}</small> : null}
            </button>
            {/* 目录展开/收起用高度动画过渡层级跳动，reduced-motion 下时长归零。 */}
            {isDirectory ? (
              <AnimatePresence initial={false}>
                {isExpanded ? (
                  <m.div
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    initial={{ height: 0, opacity: 0 }}
                    key="children"
                    style={{ overflow: "hidden" }}
                    transition={{ duration: reduceMotion ? 0 : 0.24, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <RepositoryTreeRows
                      depth={depth + 1}
                      expanded={expanded}
                      nodes={node.children}
                      onOpenFile={onOpenFile}
                      onToggleDirectory={onToggleDirectory}
                      selectedPath={selectedPath}
                    />
                  </m.div>
                ) : null}
              </AnimatePresence>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function RepositoryTreePane({
  entries,
  expanded,
  onOpenFile,
  onToggleDirectory,
  selectedPath,
}: {
  entries: GitHubRepositoryTreeEntry[];
  expanded: Set<string>;
  onOpenFile: (path: string) => void;
  onToggleDirectory: (path: string) => void;
  selectedPath: string | null;
}) {
  const [filterQuery, setFilterQuery] = useState("");
  const allNodes = useMemo(() => buildGitHubRepositoryTree(entries), [entries]);
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const { autoExpanded, matchCount, visibleNodes } = useMemo(
    () => filterRepositoryTree(entries, allNodes, normalizedQuery),
    [allNodes, entries, normalizedQuery],
  );

  return (
    <aside aria-label="原始仓库文件树" className={styles.repositoryTreePane}>
      <div className={styles.repositoryTreeFilter}>
        <div className={styles.repositoryTreeFilterRow}>
          <Search aria-hidden="true" className={styles.repositoryFilterIcon} />
          <input
            aria-label="过滤文件路径"
            autoComplete="off"
            className={styles.repositoryFilterInput}
            onChange={(event) => setFilterQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && filterQuery) {
                event.preventDefault();
                setFilterQuery("");
              }
            }}
            placeholder="过滤文件…"
            spellCheck={false}
            type="text"
            value={filterQuery}
          />
          {filterQuery ? (
            <button
              aria-label="清空过滤条件"
              className={styles.repositoryFilterClear}
              onClick={() => setFilterQuery("")}
              type="button"
            >
              <X aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {normalizedQuery ? (
          <p aria-live="polite" className={styles.repositoryFilterCount}>
            {matchCount} 个匹配
          </p>
        ) : null}
      </div>
      {normalizedQuery && visibleNodes.length === 0 ? (
        <p className={styles.repositoryTreeEmpty}>没有匹配的文件路径。</p>
      ) : (
        <RepositoryTreeRows
          expanded={normalizedQuery ? autoExpanded : expanded}
          nodes={visibleNodes}
          onOpenFile={onOpenFile}
          onToggleDirectory={onToggleDirectory}
          selectedPath={selectedPath}
        />
      )}
    </aside>
  );
}

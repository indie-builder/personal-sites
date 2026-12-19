"use client";

import { useSyncExternalStore } from "react";

const READ_IDS_KEY = "personal-site:read-ids";
const SHELF_KEY = "personal-site:reading-shelf";
const DENSITY_KEY = "personal-site:stream-density";
const MAX_READ_IDS = 2_000;

export type SavedReadingItem = {
  id: string;
  title: string;
  href: string;
  section: string;
  date: string;
  summary?: string;
  savedAt: number;
};

export type StreamDensity = "specimen" | "compact";

type LocalStoreConfig<T> = {
  key: string;
  fallback: T;
  parse: (raw: string | null) => T;
  serialize: (value: T) => string | null;
};

function readRaw(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式或配额满时保留内存态，不阻断当前会话操作。
  }
}

function createLocalStore<T>({ key, fallback, parse, serialize }: LocalStoreConfig<T>) {
  let loaded = false;
  let value = fallback;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const ensureLoaded = () => {
    if (typeof window === "undefined" || loaded) return;
    value = parse(readRaw(key));
    loaded = true;
  };

  const onStorage = (event: StorageEvent) => {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
    if (event.key !== key && event.key !== null) return;
    value = parse(event.key === null ? null : event.newValue);
    loaded = true;
    emit();
  };

  return {
    getServerSnapshot: () => fallback,
    getSnapshot: () => {
      if (typeof window === "undefined") return fallback;
      ensureLoaded();
      return value;
    },
    subscribe: (listener: () => void) => {
      if (listeners.size === 0 && typeof window !== "undefined") {
        window.addEventListener("storage", onStorage);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && typeof window !== "undefined") {
          window.removeEventListener("storage", onStorage);
        }
      };
    },
    update: (updater: (current: T) => T) => {
      ensureLoaded();
      const next = updater(value);
      if (Object.is(next, value)) return next;
      value = next;
      loaded = true;
      writeRaw(key, serialize(next));
      emit();
      return next;
    },
  };
}

const EMPTY_READ_IDS: ReadonlySet<string> = new Set();
const EMPTY_SAVED_ITEMS: readonly SavedReadingItem[] = [];

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseReadIds(raw: string | null): ReadonlySet<string> {
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) return EMPTY_READ_IDS;
  const ids = parsed.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  if (ids.length === 0) return EMPTY_READ_IDS;
  const deduped = new Set(ids);
  if (deduped.size <= MAX_READ_IDS) return deduped;
  return new Set(Array.from(deduped).slice(-MAX_READ_IDS));
}

function isSavedReadingItem(entry: unknown): entry is SavedReadingItem {
  if (typeof entry !== "object" || entry === null) return false;
  return (
    "id" in entry && typeof entry.id === "string" && entry.id.length > 0
    && "title" in entry && typeof entry.title === "string" && entry.title.length > 0
    && "href" in entry && typeof entry.href === "string" && entry.href.length > 0
    && "section" in entry && typeof entry.section === "string"
    && "date" in entry && typeof entry.date === "string"
    && "savedAt" in entry && typeof entry.savedAt === "number" && Number.isFinite(entry.savedAt)
    && (!("summary" in entry) || entry.summary === undefined || typeof entry.summary === "string")
  );
}

function parseSavedItems(raw: string | null): readonly SavedReadingItem[] {
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) return EMPTY_SAVED_ITEMS;
  const seen = new Set<string>();
  const items: SavedReadingItem[] = [];
  for (const entry of parsed) {
    if (!isSavedReadingItem(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    items.push({
      id: entry.id,
      title: entry.title,
      href: entry.href,
      section: entry.section,
      date: entry.date,
      savedAt: entry.savedAt,
      ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
    });
  }
  if (items.length === 0) return EMPTY_SAVED_ITEMS;
  items.sort((a, b) => b.savedAt - a.savedAt);
  return items;
}

const readIdsStore = createLocalStore<ReadonlySet<string>>({
  key: READ_IDS_KEY,
  fallback: EMPTY_READ_IDS,
  parse: parseReadIds,
  serialize: (ids) => (ids.size === 0 ? null : JSON.stringify(Array.from(ids))),
});

const shelfStore = createLocalStore<readonly SavedReadingItem[]>({
  key: SHELF_KEY,
  fallback: EMPTY_SAVED_ITEMS,
  parse: parseSavedItems,
  serialize: (items) => (items.length === 0 ? null : JSON.stringify(items)),
});

const densityStore = createLocalStore<StreamDensity>({
  key: DENSITY_KEY,
  fallback: "specimen",
  parse: (raw) => (raw === "compact" ? "compact" : "specimen"),
  serialize: (density) => density,
});

export function markItemRead(id: string): void {
  if (!id) return;
  readIdsStore.update((current) => {
    if (current.has(id)) return current;
    const next = Array.from(current);
    next.push(id);
    if (next.length > MAX_READ_IDS) return new Set(next.slice(-MAX_READ_IDS));
    return new Set(next);
  });
}

export function useIsItemRead(id: string): boolean {
  return useSyncExternalStore(
    readIdsStore.subscribe,
    () => readIdsStore.getSnapshot().has(id),
    () => false,
  );
}

export function useReadIdSet(): ReadonlySet<string> {
  return useSyncExternalStore(
    readIdsStore.subscribe,
    readIdsStore.getSnapshot,
    readIdsStore.getServerSnapshot,
  );
}

export function toggleSavedItem(item: Omit<SavedReadingItem, "savedAt">): boolean {
  let saved = false;
  shelfStore.update((current) => {
    const exists = current.some((entry) => entry.id === item.id);
    if (exists) {
      saved = false;
      const next = current.filter((entry) => entry.id !== item.id);
      return next.length === 0 ? EMPTY_SAVED_ITEMS : next;
    }
    saved = true;
    return [{ ...item, savedAt: Date.now() }, ...current];
  });
  return saved;
}

export function removeSavedItem(id: string): void {
  shelfStore.update((current) => {
    if (!current.some((entry) => entry.id === id)) return current;
    const next = current.filter((entry) => entry.id !== id);
    return next.length === 0 ? EMPTY_SAVED_ITEMS : next;
  });
}

export function clearSavedItems(): void {
  shelfStore.update((current) => (current.length === 0 ? current : EMPTY_SAVED_ITEMS));
}

export function formatShelfAsMarkdown(items: readonly SavedReadingItem[]): string {
  if (items.length === 0) return "";
  const origin = typeof window !== "undefined" && window.location.origin !== "null"
    ? window.location.origin
    : "";
  const lines = items.map((item) => {
    const title = item.title.replace(/\s+/g, " ").trim();
    const href = item.href.startsWith("/") && origin ? `${origin}${item.href}` : item.href;
    const meta = [item.section, item.date].filter(Boolean).join(" · ");
    const summary = item.summary?.replace(/\s+/g, " ").trim();
    const head = `- [ ] [${title}](${href})${meta ? ` — ${meta}` : ""}`;
    return summary ? `${head}\n  ${summary}` : head;
  });
  return `# 暂存夹\n\n${lines.join("\n")}\n`;
}

export function useSavedItems(): readonly SavedReadingItem[] {
  return useSyncExternalStore(
    shelfStore.subscribe,
    shelfStore.getSnapshot,
    shelfStore.getServerSnapshot,
  );
}

export function useIsItemSaved(id: string): boolean {
  return useSyncExternalStore(
    shelfStore.subscribe,
    () => shelfStore.getSnapshot().some((entry) => entry.id === id),
    () => false,
  );
}

export function setStreamDensity(density: StreamDensity): void {
  densityStore.update(() => density);
}

export function useStreamDensity(): readonly [StreamDensity, (next: StreamDensity) => void] {
  const density = useSyncExternalStore(
    densityStore.subscribe,
    densityStore.getSnapshot,
    densityStore.getServerSnapshot,
  );
  return [density, setStreamDensity] as const;
}

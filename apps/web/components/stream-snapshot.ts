import type { AiNewsListItem } from "@/lib/ai-news-types";
import type { CurationListItem } from "@/lib/curation-types";

/*
 * 流式列表的会话快照：从详情页返回列表时，恢复已加载的分页与滚动位置。
 * 桌面端真正滚动的是 .curation-home__feed 自定义容器，滚动恢复只管 window，
 * 分页数据又只在组件 state 里——所以快照同时保存两者，用 sessionStorage 随会话消亡。
 */
type StreamSnapshot = {
  hasMore: boolean;
  items: { id: string }[];
  savedAt: number;
  scrollTop: number;
};

type AiNewsStreamSnapshot = StreamSnapshot & {
  activeCategory: string | null;
  items: AiNewsListItem[];
};

type CurationStreamSnapshot = StreamSnapshot & {
  items: CurationListItem[];
};

// 只保留最近这么多条：足够覆盖几次「加载更多」，又不至于撑爆 sessionStorage。
const MAX_SNAPSHOT_ITEMS = 400;
// 快照有效期：超过这个时间即使首条 id 一致也不再恢复，隔太久的会话从头看更合理。
const SNAPSHOT_TTL_MS = 30 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isAiNewsListItem(value: unknown): value is AiNewsListItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string"
    && value.id.length > 0
    && typeof value.title === "string"
    && typeof value.summary === "string"
    && typeof value.category === "string"
    && typeof value.sourceName === "string"
    && typeof value.selected === "boolean"
    && isNullableString(value.publishedAt)
  );
}

function isCurationMedia(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.type === "photo" || value.type === "video" || value.type === "animated_gif")
    && typeof value.url === "string"
    && value.url.length > 0
    && isNullableString(value.previewUrl)
    && (value.videoUrl === undefined || isNullableString(value.videoUrl))
    && (value.width === null || (typeof value.width === "number" && Number.isInteger(value.width) && value.width > 0))
    && (value.height === null || (typeof value.height === "number" && Number.isInteger(value.height) && value.height > 0))
    && (value.durationMs === undefined || value.durationMs === null || (typeof value.durationMs === "number" && Number.isInteger(value.durationMs) && value.durationMs >= 0))
  );
}

function isCurationDesign(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  return (
    isStringArray(value.categories)
    && typeof value.classifiedAt === "string"
    && typeof value.confidence === "number"
    && Number.isFinite(value.confidence)
    && isStringArray(value.evidence)
    && typeof value.reason === "string"
    && typeof value.relevant === "boolean"
    && (value.status === "include" || value.status === "exclude")
  );
}

function isCurationListItem(value: unknown): value is CurationListItem {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string"
    || value.id.length === 0
    || typeof value.title !== "string"
    || value.title.length === 0
    || typeof value.summary !== "string"
    || value.summary.length === 0
    || typeof value.text !== "string"
    || value.text.length === 0
    || !isNullableString(value.collectedAt)
    || !isNullableString(value.publishedAt)
    || !isStringArray(value.attachments)
    || !isStringArray(value.tags)
    || value.tags.length === 0
    || !Array.isArray(value.media)
    || !value.media.every(isCurationMedia)
    || !isCurationDesign(value.design)
  ) {
    return false;
  }
  const { author, source } = value;
  if (!isRecord(author) || typeof author.handle !== "string" || typeof author.name !== "string") return false;
  if (
    !isRecord(source)
    || typeof source.label !== "string"
    || source.label.length === 0
    || (source.platform !== "x" && source.platform !== "douyin")
    || typeof source.url !== "string"
    || source.url.length === 0
  ) {
    return false;
  }
  return true;
}

/**
 * 同一套快照约定的工厂：写入前截断条数；读取时用轻量类型守卫校验结构（避免在
 * 客户端入口引入整套 Effect Schema 运行时），且只在快照首条与当前 SSR 首条 id
 * 一致（数据集没变）且未过期时返回，其余情况一律返回 null。
 */
function createStreamSnapshot<Snapshot extends StreamSnapshot>(config: {
  storageKey: string;
  validate: (value: unknown) => value is Snapshot;
}) {
  return {
    to(state: Omit<Snapshot, "savedAt">, now = Date.now()): Snapshot {
      return { ...state, items: state.items.slice(0, MAX_SNAPSHOT_ITEMS), savedAt: now } as Snapshot;
    },
    from(raw: string | null, headId: string | undefined, now = Date.now()): Snapshot | null {
      if (!raw || !headId) return null;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!config.validate(parsed)) return null;
        if (parsed.items[0].id !== headId) return null;
        if (now - parsed.savedAt > SNAPSHOT_TTL_MS) return null;
        return parsed;
      } catch {
        return null;
      }
    },
    write(snapshot: Snapshot, storageKey = config.storageKey) {
      try {
        window.sessionStorage.setItem(storageKey, JSON.stringify(snapshot));
      } catch {
        // 隐私模式或配额满时静默放弃，快照只是体验增强。
      }
    },
    read(headId: string | undefined, storageKey = config.storageKey): Snapshot | null {
      try {
        return this.from(window.sessionStorage.getItem(storageKey), headId);
      } catch {
        return null;
      }
    },
  };
}

function isBaseSnapshot(value: unknown): value is Record<string, unknown> & StreamSnapshot {
  if (!isRecord(value)) return false;
  return (
    typeof value.hasMore === "boolean"
    && typeof value.savedAt === "number"
    && Number.isFinite(value.savedAt)
    && isFiniteNonNegative(value.scrollTop)
    && Array.isArray(value.items)
    && value.items.length >= 1
  );
}

// —— 每日动态 ——

export const aiNewsStreamSnapshot = createStreamSnapshot<AiNewsStreamSnapshot>({
  storageKey: "ai-news-stream-v1",
  validate(value): value is AiNewsStreamSnapshot {
    return (
      isBaseSnapshot(value)
      && isNullableString(value.activeCategory)
      && value.items.every(isAiNewsListItem)
    );
  },
});

// —— 剪报簿（每日关注 / 设计收藏 / 抖音收藏共用条目结构，仅存储 key 不同）——

export const curationStreamSnapshot = createStreamSnapshot<CurationStreamSnapshot>({
  storageKey: "curation-stream-v1",
  validate(value): value is CurationStreamSnapshot {
    return isBaseSnapshot(value) && value.items.every(isCurationListItem);
  },
});

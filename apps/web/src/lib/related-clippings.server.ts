import { attempt, type OperationError } from "@site/effect";
import "@tanstack/react-start/server-only";

import { statSync } from "node:fs";
import { Effect, Schema, Struct } from "effect";

import { resolveLocalDataFile } from "@/lib/bundled-file";
import { PROMPT_TAG } from "@/lib/curation";
import { formatCurationDate } from "@/lib/curation-format";
import { curationItemSchema } from "@/lib/curation-schema";
import { getOpenSourceListEntries } from "@/lib/open-source";
import { getOpenSourceCategoryLabel, getOpenSourceDimensionLabel } from "@/lib/open-source-types";
import { contentJsonRowSchema, getPublicDatabase } from "@/lib/public-database";

const STAT_CHECK_INTERVAL_MS = 1_000;
const MIN_CANDIDATE_SCORE = 0.05;
const MIN_CROSS_SECTION_SCORE = 0.12;
const CROSS_SECTION_RATIO = 0.3;
const TAG_BOOST_FACTOR = 0.06;
const MAX_TAG_BOOST = 0.6;
const GENERIC_TAG = "其他";

const curationRelatedRowSchema = curationItemSchema.mapFields(
  Struct.pick(["collectedAt", "design", "id", "publishedAt", "source", "summary", "tags", "title"]),
);

const decodeContentJsonRow = Schema.decodeUnknownSync(contentJsonRowSchema);
const decodeCurationRelatedRow = Schema.decodeUnknownSync(curationRelatedRowSchema);

const zhWordSegmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });

const STOPWORDS = new Set([
  "的", "了", "和", "是", "在", "与", "为", "及", "等", "把", "被", "将", "对", "向", "从", "到",
  "中", "上", "下", "可", "能", "会", "也", "都", "就", "而", "但", "或", "并", "让", "通过",
  "支持", "提供", "基于", "一个", "这是", "其他", "我们", "可以", "进行", "实现", "使用", "相关",
  "以及", "同时", "而且", "如果", "这个", "这些", "那个", "那些", "没有", "已经", "正在", "与其",
  "不如", "还是", "虽然", "但是", "不过", "因为", "所以", "然后", "这样", "那样", "这种", "那种",
  "自己", "他们", "她们", "它们", "是否", "不能", "不要", "其实", "甚至", "作为", "关于", "对于",
  "根据", "按照", "或者", "而是", "不仅", "即使", "尽管", "由于", "因此", "此外", "另外", "其中",
  "之一", "之后", "之前", "以来",
  "the", "and", "for", "with", "from", "that", "this", "into", "onto", "over", "your", "are",
  "was", "were", "has", "have", "had", "can", "will", "not", "but", "all", "use", "using", "via",
  "its", "our", "you", "how", "why", "what",
]);

const ASCII_TOKEN_PATTERN = /^[a-z][a-z0-9._-]*$/u;
const CJK_TOKEN_PATTERN = /^[\u3400-\u9FFF]{2,}$/u;

export type RelatedClipping = {
  id: string;
  title: string;
  href: string;
  sectionLabel: string;
  date: string;
  reason: string;
};

type CorpusSection = "daily" | "design" | "douyin" | "open-source" | "prompts";

type RawCorpusItem = {
  date: string;
  href: string;
  id: string;
  isPrompt: boolean;
  key: string;
  meaningfulTags: string[];
  section: CorpusSection;
  sectionLabel: string;
  sortDate: string;
  termWeights: Map<string, number>;
  title: string;
};

type CorpusEntry = Omit<RawCorpusItem, "termWeights"> & {
  norm: number;
  tagSet: Set<string>;
  vector: Map<string, number>;
};

type Posting = {
  index: number;
  weight: number;
};

type RelatedCorpus = {
  byCurationId: Map<string, CorpusEntry>;
  byOpenSourceSlug: Map<string, CorpusEntry>;
  entries: CorpusEntry[];
  lastCheckedAt: number;
  mtimeMs: number;
  postings: Map<string, Posting[]>;
  tagIdf: Map<string, number>;
};

const relatedCorpusCaches = new WeakMap<object, RelatedCorpus>();

function addTokenWeights(target: Map<string, number>, text: string, weight: number) {
  for (const segment of zhWordSegmenter.segment(text)) {
    if (!segment.isWordLike) continue;
    const token = segment.segment.trim().toLocaleLowerCase("en-US");
    if (token.length < 2 || STOPWORDS.has(token)) continue;
    if (!ASCII_TOKEN_PATTERN.test(token) && !CJK_TOKEN_PATTERN.test(token)) continue;
    target.set(token, (target.get(token) ?? 0) + weight);
  }
}

function resolveCurationSection(platform: "douyin" | "x", isPrompt: boolean, isDesign: boolean) {
  if (platform === "douyin") {
    return { section: "douyin" as const, sectionLabel: "抖音收藏", basePath: "/curation" };
  }
  if (isPrompt) {
    return { section: "prompts" as const, sectionLabel: "提示词", basePath: "/prompts" };
  }
  if (isDesign) {
    return { section: "design" as const, sectionLabel: "设计收藏", basePath: "/design" };
  }
  return { section: "daily" as const, sectionLabel: "每日关注", basePath: "/curation" };
}

function buildCorpus(
  rawItems: RawCorpusItem[],
  lastCheckedAt: number,
  mtimeMs: number,
): RelatedCorpus {
  const docCount = rawItems.length;
  const termDf = new Map<string, number>();
  const tagDf = new Map<string, number>();

  for (const item of rawItems) {
    for (const term of item.termWeights.keys()) {
      termDf.set(term, (termDf.get(term) ?? 0) + 1);
    }
    for (const tag of new Set(item.meaningfulTags)) {
      tagDf.set(tag, (tagDf.get(tag) ?? 0) + 1);
    }
  }

  const termIdf = new Map<string, number>();
  for (const [term, df] of termDf) {
    termIdf.set(term, Math.log((docCount + 1) / (df + 1)) + 1);
  }

  const tagIdf = new Map<string, number>();
  for (const [tag, df] of tagDf) {
    tagIdf.set(tag, Math.log((docCount + 1) / (df + 1)) + 1);
  }

  const byCurationId = new Map<string, CorpusEntry>();
  const byOpenSourceSlug = new Map<string, CorpusEntry>();
  const entries: CorpusEntry[] = [];
  const postings = new Map<string, Posting[]>();

  for (const item of rawItems) {
    const vector = new Map<string, number>();
    let squaredNorm = 0;
    for (const [term, rawWeight] of item.termWeights) {
      const idf = termIdf.get(term) ?? 1;
      const value = (1 + Math.log(rawWeight)) * idf;
      vector.set(term, value);
      squaredNorm += value * value;
    }
    const norm = Math.sqrt(squaredNorm);
    const index = entries.length;

    if (norm > 0) {
      for (const [term, value] of vector) {
        const list = postings.get(term);
        const posting = { index, weight: value / norm };
        if (list) list.push(posting);
        else postings.set(term, [posting]);
      }
    }

    const entry: CorpusEntry = {
      date: item.date,
      href: item.href,
      id: item.id,
      isPrompt: item.isPrompt,
      key: item.key,
      meaningfulTags: item.meaningfulTags,
      norm,
      section: item.section,
      sectionLabel: item.sectionLabel,
      sortDate: item.sortDate,
      tagSet: new Set(item.meaningfulTags),
      title: item.title,
      vector,
    };
    entries.push(entry);
    if (entry.section === "open-source") {
      byOpenSourceSlug.set(entry.id, entry);
    } else {
      byCurationId.set(entry.id, entry);
    }
  }

  return { byCurationId, byOpenSourceSlug, entries, lastCheckedAt, mtimeMs, postings, tagIdf };
}

function getRelatedCorpus(): Effect.Effect<RelatedCorpus, OperationError> {
  return Effect.gen(function* () {
    const database = yield* attempt("related-clippings.db", getPublicDatabase);
    const cached = relatedCorpusCaches.get(database);
    const now = Date.now();
    if (cached && now - cached.lastCheckedAt < STAT_CHECK_INTERVAL_MS) {
      return cached;
    }

    const mtimeMs = yield* attempt("related-clippings.stat", () => {
      const localFile = resolveLocalDataFile("curation.sqlite");
      return localFile ? statSync(localFile).mtimeMs : 0;
    });
    if (cached && cached.mtimeMs === mtimeMs) {
      cached.lastCheckedAt = now;
      return cached;
    }

    const openSourceEntries = yield* getOpenSourceListEntries();
    return yield* attempt("related-clippings.index", () => {
      const rawItems: RawCorpusItem[] = [];

      const rows = database.prepare("SELECT content_json FROM curation_items").all();
      for (const rawRow of rows) {
        const item = decodeCurationRelatedRow(JSON.parse(decodeContentJsonRow(rawRow).content_json));
        const platform = item.source.platform;
        const isPrompt = platform === "x" && item.tags.includes(PROMPT_TAG);
        const isDesign = platform === "x" && item.design?.status === "include";
        const { basePath, section, sectionLabel } = resolveCurationSection(platform, isPrompt, isDesign);
        const meaningfulTags = [...new Set(item.tags.filter((tag) => tag !== GENERIC_TAG))];
        const termWeights = new Map<string, number>();
        addTokenWeights(termWeights, item.title, 3);
        addTokenWeights(termWeights, meaningfulTags.join(" "), 2);
        addTokenWeights(termWeights, item.summary, 1);

        rawItems.push({
          date: formatCurationDate(item),
          href: `${basePath}/${encodeURIComponent(item.id)}`,
          id: item.id,
          isPrompt,
          key: `curation:${item.id}`,
          meaningfulTags,
          section,
          sectionLabel,
          sortDate: item.collectedAt ?? item.publishedAt ?? "",
          termWeights,
          title: item.title,
        });
      }

      for (const entry of openSourceEntries) {
        const categoryLabel = getOpenSourceCategoryLabel(entry.category);
        const dimensionLabels = entry.dimensions.map(getOpenSourceDimensionLabel);
        const meaningfulTags = [...new Set([categoryLabel, ...dimensionLabels])];
        const termWeights = new Map<string, number>();
        addTokenWeights(termWeights, `${entry.repository} ${entry.slug}`, 3);
        addTokenWeights(termWeights, [...meaningfulTags, entry.category, ...entry.dimensions].join(" "), 2);
        addTokenWeights(termWeights, entry.sourceSummary, 1);

        rawItems.push({
          date: formatCurationDate({ collectedAt: entry.checkedAt, publishedAt: null }),
          href: `/open-source/${encodeURIComponent(entry.slug)}`,
          id: entry.slug,
          isPrompt: false,
          key: `open-source:${entry.slug}`,
          meaningfulTags,
          section: "open-source",
          sectionLabel: "开源关注",
          sortDate: entry.checkedAt,
          termWeights,
          title: entry.repository,
        });
      }

      const corpus = buildCorpus(rawItems, now, mtimeMs);
      if (database.readonly) relatedCorpusCaches.set(database, corpus);
      return corpus;
    });
  });
}

function buildReason(source: CorpusEntry, candidate: CorpusEntry, corpus: RelatedCorpus) {
  if (candidate.section === "open-source" && source.section !== "open-source") {
    return "关联开源项目";
  }

  let bestTag: string | null = null;
  let bestTagIdf = -1;
  let sharesPromptTag = false;
  for (const tag of candidate.meaningfulTags) {
    if (!source.tagSet.has(tag)) continue;
    if (tag === PROMPT_TAG) {
      sharesPromptTag = true;
      continue;
    }
    const idf = corpus.tagIdf.get(tag) ?? 0;
    if (idf > bestTagIdf) {
      bestTag = tag;
      bestTagIdf = idf;
    }
  }

  if (bestTag) return `同主题 · ${bestTag}`;
  if (sharesPromptTag || (source.isPrompt && candidate.isPrompt)) return "同属提示词";
  return "内容相近";
}

function rankRelated(source: CorpusEntry, corpus: RelatedCorpus, limit: number): RelatedClipping[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const resolvedLimit = Math.trunc(limit);

  const cosineByIndex = new Map<number, number>();
  if (source.norm > 0) {
    for (const [term, value] of source.vector) {
      const postings = corpus.postings.get(term);
      if (!postings) continue;
      const sourceUnitWeight = value / source.norm;
      for (const posting of postings) {
        cosineByIndex.set(posting.index, (cosineByIndex.get(posting.index) ?? 0) + sourceUnitWeight * posting.weight);
      }
    }
  }

  const scored: Array<{ entry: CorpusEntry; score: number }> = [];
  for (let index = 0; index < corpus.entries.length; index += 1) {
    const candidate = corpus.entries[index]!;
    if (candidate.key === source.key) continue;

    let tagBoost = 0;
    for (const tag of candidate.meaningfulTags) {
      if (source.tagSet.has(tag)) {
        tagBoost += (corpus.tagIdf.get(tag) ?? 0) * TAG_BOOST_FACTOR;
      }
    }
    const cosine = cosineByIndex.get(index) ?? 0;
    const score = cosine + Math.min(tagBoost, MAX_TAG_BOOST);
    if (score >= MIN_CANDIDATE_SCORE) {
      scored.push({ entry: candidate, score });
    }
  }

  if (scored.length === 0) return [];

  const compareScored = (
    left: { entry: CorpusEntry; score: number },
    right: { entry: CorpusEntry; score: number },
  ) =>
    right.score - left.score
    || right.entry.sortDate.localeCompare(left.entry.sortDate)
    || left.entry.key.localeCompare(right.entry.key);

  scored.sort(compareScored);

  const selected = scored.slice(0, resolvedLimit);
  const topScore = selected[0]!.score;
  const hasCrossSection = selected.some((item) => item.entry.section !== source.section);

  if (resolvedLimit >= 2 && !hasCrossSection) {
    const minCrossScore = Math.max(MIN_CROSS_SECTION_SCORE, topScore * CROSS_SECTION_RATIO);
    const crossCandidate = scored
      .slice(resolvedLimit)
      .find((item) => item.entry.section !== source.section && item.score >= minCrossScore);
    if (crossCandidate) {
      selected[resolvedLimit - 1] = crossCandidate;
      selected.sort(compareScored);
    }
  }

  return selected.map(({ entry }) => ({
    date: entry.date,
    href: entry.href,
    id: entry.id,
    reason: buildReason(source, entry, corpus),
    sectionLabel: entry.sectionLabel,
    title: entry.title,
  }));
}

export function findRelatedClippingsForCuration(
  id: string,
  limit = 3,
): Effect.Effect<RelatedClipping[], OperationError> {
  return Effect.gen(function* () {
    const corpus = yield* getRelatedCorpus();
    const source = corpus.byCurationId.get(id);
    if (!source) return [];
    return rankRelated(source, corpus, limit);
  });
}

export function findRelatedClippingsForOpenSource(
  slug: string,
  limit = 3,
): Effect.Effect<RelatedClipping[], OperationError> {
  return Effect.gen(function* () {
    const corpus = yield* getRelatedCorpus();
    const source = corpus.byOpenSourceSlug.get(slug);
    if (!source) return [];
    return rankRelated(source, corpus, limit);
  });
}

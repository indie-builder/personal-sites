import { attempt, type OperationError } from "@site/effect";
import "@tanstack/react-start/server-only";

import { statSync } from "node:fs";
import { Effect, Schema } from "effect";

import { getAiNewsArchive } from "@/lib/ai-news-archive.server";
import {
  MONTH_PARAM_PATTERN,
  type ArchiveAtlasData,
  type ArchiveAtlasMonth,
  type ArchiveAtlasTagCount,
  type ArchiveAtlasTotals,
} from "@/lib/archive-atlas-types";
import { resolveLocalDataFile } from "@/lib/bundled-file";
import { PROMPT_TAG } from "@/lib/curation";
import { getPublicDatabase } from "@/lib/public-database";

const TOP_TAG_LIMIT = 8;
const MONTH_TOP_TAG_LIMIT = 5;

const curationMonthRowSchema = Schema.Struct({
  count: Schema.Number,
  design_count: Schema.NullOr(Schema.Number),
  month: Schema.NullOr(Schema.String),
  platform: Schema.NullOr(Schema.String),
  prompt_count: Schema.NullOr(Schema.Number),
});

const curationTagMonthRowSchema = Schema.Struct({
  count: Schema.Number,
  month: Schema.NullOr(Schema.String),
  tag: Schema.String,
});

const aiNewsMonthRowSchema = Schema.Struct({
  count: Schema.Number,
  month: Schema.NullOr(Schema.String),
});

const countRowSchema = Schema.Struct({
  count: Schema.Number,
});

const decodeCurationMonthRows = Schema.decodeUnknownSync(Schema.Array(curationMonthRowSchema));
const decodeCurationTagMonthRows = Schema.decodeUnknownSync(Schema.Array(curationTagMonthRowSchema));
const decodeAiNewsMonthRows = Schema.decodeUnknownSync(Schema.Array(aiNewsMonthRowSchema));
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);

const CURATION_MONTH_SQL = `
  SELECT
    substr(coalesce(collected_at, published_at), 1, 7) AS month,
    json_extract(content_json, '$.source.platform') AS platform,
    COUNT(*) AS count,
    SUM(CASE WHEN json_extract(content_json, '$.design.status') = 'include' THEN 1 ELSE 0 END) AS design_count,
    SUM(CASE WHEN EXISTS (SELECT 1 FROM json_each(content_json, '$.tags') WHERE value = ?) THEN 1 ELSE 0 END) AS prompt_count
  FROM curation_items
  GROUP BY month, platform
`;

const CURATION_TAG_MONTH_SQL = `
  SELECT
    substr(coalesce(c.collected_at, c.published_at), 1, 7) AS month,
    j.value AS tag,
    COUNT(DISTINCT c.id) AS count
  FROM curation_items c, json_each(c.content_json, '$.tags') j
  WHERE json_extract(c.content_json, '$.source.platform') = 'x'
    AND typeof(j.value) = 'text'
  GROUP BY month, tag
`;

const OPEN_SOURCE_COUNT_SQL = "SELECT COUNT(*) AS count FROM open_source_items";

const AI_NEWS_MONTH_SQL = `
  SELECT
    substr(coalesce(published_at, synced_at), 1, 7) AS month,
    COUNT(*) AS count
  FROM items
  GROUP BY month
`;

type AtlasCacheEntry = {
  aiNewsArchive: object;
  aiNewsMtimeMs: number;
  curationMtimeMs: number;
  data: ArchiveAtlasData;
};

let atlasCache = new WeakMap<object, AtlasCacheEntry>();

function readMtimeMs(filename: "ai-news.sqlite" | "curation.sqlite"): number {
  const localFile = resolveLocalDataFile(filename);
  return localFile ? statSync(localFile).mtimeMs : 0;
}

function getOrCreateMonth(map: Map<string, ArchiveAtlasMonth>, month: string): ArchiveAtlasMonth {
  let entry = map.get(month);
  if (!entry) {
    entry = {
      aiNews: 0,
      curation: 0,
      design: 0,
      douyin: 0,
      month,
      prompts: 0,
      topTags: [],
      total: 0,
    };
    map.set(month, entry);
  }
  return entry;
}

function compareTagCounts(left: ArchiveAtlasTagCount, right: ArchiveAtlasTagCount): number {
  return right.count - left.count || left.tag.localeCompare(right.tag, "zh-CN");
}

function computeArchiveAtlas(): ArchiveAtlasData {
  const database = getPublicDatabase();
  const aiNewsArchive = getAiNewsArchive();
  const curationMtimeMs = readMtimeMs("curation.sqlite");
  const aiNewsMtimeMs = readMtimeMs("ai-news.sqlite");
  const canCache = database.readonly && aiNewsArchive.readonly;

  if (canCache) {
    const cached = atlasCache.get(database);
    if (
      cached
      && cached.aiNewsArchive === aiNewsArchive
      && cached.curationMtimeMs === curationMtimeMs
      && cached.aiNewsMtimeMs === aiNewsMtimeMs
    ) {
      return cached.data;
    }
  }

  const monthMap = new Map<string, ArchiveAtlasMonth>();
  const totals: ArchiveAtlasTotals = {
    aiNews: 0,
    all: 0,
    curation: 0,
    design: 0,
    douyin: 0,
    openSource: 0,
    prompts: 0,
  };

  const curationRows = decodeCurationMonthRows(database.prepare(CURATION_MONTH_SQL).all(PROMPT_TAG));
  for (const row of curationRows) {
    const designCount = row.design_count ?? 0;
    const promptCount = row.prompt_count ?? 0;
    const isValidMonth = row.month !== null && MONTH_PARAM_PATTERN.test(row.month);
    if (row.platform === "x") {
      totals.curation += row.count;
      totals.design += designCount;
      totals.prompts += promptCount;
      if (isValidMonth) {
        const entry = getOrCreateMonth(monthMap, row.month!);
        entry.curation += row.count;
        entry.design += designCount;
        entry.prompts += promptCount;
      }
    } else if (row.platform === "douyin") {
      totals.douyin += row.count;
      if (isValidMonth) {
        const entry = getOrCreateMonth(monthMap, row.month!);
        entry.douyin += row.count;
      }
    }
  }

  const aiNewsRows = decodeAiNewsMonthRows(aiNewsArchive.prepare(AI_NEWS_MONTH_SQL).all());
  for (const row of aiNewsRows) {
    totals.aiNews += row.count;
    if (row.month !== null && MONTH_PARAM_PATTERN.test(row.month)) {
      const entry = getOrCreateMonth(monthMap, row.month);
      entry.aiNews += row.count;
    }
  }

  totals.openSource = decodeCountRow(database.prepare(OPEN_SOURCE_COUNT_SQL).get()).count;
  totals.all = totals.curation + totals.douyin + totals.aiNews + totals.openSource;

  const tagRows = decodeCurationTagMonthRows(database.prepare(CURATION_TAG_MONTH_SQL).all());
  const globalTagCounts = new Map<string, number>();
  const monthTagCounts = new Map<string, Map<string, number>>();
  for (const row of tagRows) {
    globalTagCounts.set(row.tag, (globalTagCounts.get(row.tag) ?? 0) + row.count);
    if (row.month !== null && MONTH_PARAM_PATTERN.test(row.month)) {
      let bucket = monthTagCounts.get(row.month);
      if (!bucket) {
        bucket = new Map();
        monthTagCounts.set(row.month, bucket);
      }
      bucket.set(row.tag, (bucket.get(row.tag) ?? 0) + row.count);
    }
  }

  const topTags = [...globalTagCounts.entries()]
    .map(([tag, count]) => ({ count, tag }))
    .sort(compareTagCounts)
    .slice(0, TOP_TAG_LIMIT)
    .map(({ tag }) => tag);

  const months = [...monthMap.values()]
    .sort((left, right) => left.month.localeCompare(right.month))
    .map((entry) => {
      const bucket = monthTagCounts.get(entry.month);
      const monthTopTags = bucket
        ? [...bucket.entries()]
            .map(([tag, count]) => ({ count, tag }))
            .sort(compareTagCounts)
            .slice(0, MONTH_TOP_TAG_LIMIT)
        : [];
      return {
        ...entry,
        topTags: monthTopTags,
        total: entry.curation + entry.douyin + entry.aiNews,
      };
    });

  const matrix: Record<string, Record<string, number>> = {};
  for (const tag of topTags) {
    const row: Record<string, number> = {};
    for (const entry of months) {
      row[entry.month] = monthTagCounts.get(entry.month)?.get(tag) ?? 0;
    }
    matrix[tag] = row;
  }

  const data: ArchiveAtlasData = {
    matrix,
    months,
    range: {
      from: months[0]?.month ?? "",
      to: months.at(-1)?.month ?? "",
    },
    topTags,
    totals,
  };

  if (canCache) {
    atlasCache.set(database, {
      aiNewsArchive,
      aiNewsMtimeMs,
      curationMtimeMs,
      data,
    });
  }

  return data;
}

export function getArchiveAtlas(): Effect.Effect<ArchiveAtlasData, OperationError> {
  return attempt("archive-atlas.read", computeArchiveAtlas);
}

export function resetArchiveAtlasCacheForTests(): void {
  atlasCache = new WeakMap();
}

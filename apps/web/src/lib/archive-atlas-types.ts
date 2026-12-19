export const MONTH_PARAM_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export type ArchiveAtlasTagCount = {
  tag: string;
  count: number;
};

export type ArchiveAtlasMonth = {
  month: string;
  curation: number;
  douyin: number;
  design: number;
  prompts: number;
  aiNews: number;
  total: number;
  topTags: ArchiveAtlasTagCount[];
};

export type ArchiveAtlasTotals = {
  all: number;
  curation: number;
  douyin: number;
  design: number;
  prompts: number;
  aiNews: number;
  openSource: number;
};

export type ArchiveAtlasData = {
  range: { from: string; to: string };
  totals: ArchiveAtlasTotals;
  months: ArchiveAtlasMonth[];
  topTags: string[];
  matrix: Record<string, Record<string, number>>;
};

import { createFileRoute } from "@tanstack/react-router";
import { Result, Schema } from "effect";

import { MONTH_PARAM_PATTERN } from "@/lib/archive-atlas-types";
import { getCurationPage, isKnownCurationTag } from "@/lib/curation";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import { createPaginatedFeedRoute } from "@/lib/paginated-route";

const tagSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));

function parseCurationFilter(url: URL): { key: string; value: { month: string | null; tag: string | null } } | Response {
  const tagValues = url.searchParams.getAll("tag");
  const monthValues = url.searchParams.getAll("month");
  if (tagValues.length > 1 || monthValues.length > 1) {
    return Response.json(
      { error: "筛选参数无效。" },
      { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
    );
  }
  let tag: string | null = null;
  if (tagValues.length === 1) {
    const raw = tagValues[0]!;
    const parsed = raw === raw.trim() ? Schema.decodeUnknownResult(tagSchema)(raw) : null;
    if (!parsed || Result.isFailure(parsed) || !isKnownCurationTag(parsed.success, false)) {
      return Response.json(
        { error: "分类参数无效。" },
        { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
      );
    }
    tag = parsed.success;
  }
  let month: string | null = null;
  if (monthValues.length === 1) {
    const rawMonth = monthValues[0]!;
    if (!MONTH_PARAM_PATTERN.test(rawMonth)) {
      return Response.json(
        { error: "月份参数无效。" },
        { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
      );
    }
    month = rawMonth;
  }
  return { key: `${tag ?? ""}|${month ?? ""}`, value: { month, tag } };
}

const handleGetCuration = createPaginatedFeedRoute<{ month: string | null; tag: string | null }>({
  allowedParams: ["tag", "month"],
  label: "策展内容",
  maxCacheEntries: 256,
  pageStep: CURATION_PAGE_SIZE,
  parseExtra: parseCurationFilter,
  readPage: (offset, limit, filter) => getCurationPage(offset, limit, filter.tag, filter.month),
});

// 读随部署打包的本地 sqlite；分页档位固定为客户端的 CURATION_PAGE_SIZE，
// 与 /api/ai-news 的参数语义保持一致。
export const Route = createFileRoute("/api/curation")({
  server: {
    handlers: {
      GET: ({ request }) => handleGetCuration(request),
    },
  },
});

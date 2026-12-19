import { createFileRoute } from "@tanstack/react-router";
import { Result, Schema } from "effect";

import { getPromptsCurationPage, isKnownCurationTag } from "@/lib/curation";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import { createPaginatedFeedRoute } from "@/lib/paginated-route";

const tagSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));

function parsePromptsTag(url: URL): { key: string; value: string | null } | Response {
  const tagValues = url.searchParams.getAll("tag");
  if (tagValues.length > 1) {
    return Response.json(
      { error: "分类参数无效。" },
      { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
    );
  }
  if (tagValues.length === 0) return { key: "", value: null };
  const raw = tagValues[0]!;
  const parsed = raw === raw.trim() ? Schema.decodeUnknownResult(tagSchema)(raw) : null;
  if (!parsed || Result.isFailure(parsed) || !isKnownCurationTag(parsed.success, true)) {
    return Response.json(
      { error: "分类参数无效。" },
      { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
    );
  }
  return { key: parsed.success, value: parsed.success };
}

const handleGetPrompts = createPaginatedFeedRoute<string | null>({
  allowedParams: ["tag"],
  label: "提示词",
  maxCacheEntries: 256,
  pageStep: CURATION_PAGE_SIZE,
  parseExtra: parsePromptsTag,
  readPage: (offset, limit, tag) => getPromptsCurationPage(offset, limit, tag),
});

// 与 /api/curation 同源，只收窄到带「提示词」标签的 X 条目；tag 只放行子集内已有标签。
export const Route = createFileRoute("/api/prompts")({
  server: {
    handlers: {
      GET: ({ request }) => handleGetPrompts(request),
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";
import { Result, Schema } from "effect";

import { getPromptsCurationPage, isKnownCurationTag } from "@/lib/curation";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import { createPaginatedFeedRoute } from "@/lib/paginated-route";

const tagSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));

// 与 /api/curation 同源，只收窄到带「提示词」标签的 X 条目；tag 只放行子集内已有标签。
export const Route = createFileRoute("/api/prompts")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const url = URL.parse(request.url);
        const tagValues = url ? url.searchParams.getAll("tag") : [];
        if (!url || tagValues.length > 1) {
          return Response.json(
            { error: "分类参数无效。" },
            { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
          );
        }
        let tag: string | null = null;
        if (tagValues.length === 1) {
          const raw = tagValues[0]!;
          const parsed = raw === raw.trim() ? Schema.decodeUnknownResult(tagSchema)(raw) : null;
          if (!parsed || Result.isFailure(parsed) || !isKnownCurationTag(parsed.success, true)) {
            return Response.json(
              { error: "分类参数无效。" },
              { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
            );
          }
          tag = parsed.success;
        }
        return createPaginatedFeedRoute({
          allowedParams: ["tag"],
          label: "提示词",
          pageStep: CURATION_PAGE_SIZE,
          readPage: (offset, limit) => getPromptsCurationPage(offset, limit, tag),
        })(request);
      },
    },
  },
});

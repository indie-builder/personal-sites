import { createFileRoute } from "@tanstack/react-router";
import { Result, Schema } from "effect";

import { getCurationPage, isKnownCurationTag } from "@/lib/curation";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import { createPaginatedFeedRoute } from "@/lib/paginated-route";

const tagSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));

// 读随部署打包的本地 sqlite（不经任何框架缓存层）；分页档位固定为客户端的
// CURATION_PAGE_SIZE，与 /api/ai-news 的参数语义保持一致。
export const Route = createFileRoute("/api/curation")({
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
          if (!parsed || Result.isFailure(parsed) || !isKnownCurationTag(parsed.success, false)) {
            return Response.json(
              { error: "分类参数无效。" },
              { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
            );
          }
          tag = parsed.success;
        }
        return createPaginatedFeedRoute({
          allowedParams: ["tag"],
          label: "策展内容",
          pageStep: CURATION_PAGE_SIZE,
          readPage: (offset, limit) => getCurationPage(offset, limit, tag),
        })(request);
      },
    },
  },
});

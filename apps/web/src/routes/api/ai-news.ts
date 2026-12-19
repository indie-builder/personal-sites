import { createFileRoute } from "@tanstack/react-router";

import { getAiNewsPage } from "@/lib/ai-news";
import { AI_NEWS_PAGE_SIZE } from "@/lib/ai-news-types";
import { AI_NEWS_MAX_OFFSET } from "@/lib/page-cache";
import { createPaginatedFeedRoute } from "@/lib/paginated-route";

// 每日动态合并 SQLite 历史与 Supabase 增量：分页档位固定为客户端的 AI_NEWS_PAGE_SIZE，
// 只放行步长对齐的 offset 与固定 limit，避免随机分页参数绕过 CDN 打穿 Supabase。
export const Route = createFileRoute("/api/ai-news")({
  server: {
    handlers: {
      GET: ({ request }) =>
        createPaginatedFeedRoute({
          label: "每日动态",
          maxOffset: AI_NEWS_MAX_OFFSET,
          pageStep: AI_NEWS_PAGE_SIZE,
          readPage: getAiNewsPage,
        })(request),
    },
  },
});

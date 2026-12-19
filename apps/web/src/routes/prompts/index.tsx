import { Await, createFileRoute } from "@tanstack/react-router";

import { TaggedCurationStream } from "@/components/curation-stream";
import { FeedPage } from "@/components/page-shell";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import { canonicalLinks } from "@/lib/metadata";
import { DEPLOY_FROZEN_BROWSER_SECONDS, DEPLOY_FROZEN_CDN_SECONDS, pageCacheControl, REDIRECT_CACHE_CONTROL } from "@/lib/page-cache";
import { fetchPromptsPage } from "@/src/functions/content";

// 提示词是每日关注里带「提示词」标签的公开子集，复用同一份策展投影与本机 SQLite；
// 筛选状态放在 URL（tag），详情页点标签可回到同类内容。
export const Route = createFileRoute("/prompts/")({
  server: {
    handlers: {
      GET: async ({ request, next }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size === 0) return next();
        const entries = [...url.searchParams.entries()];
        const rawTag = entries.find(([key]) => key === "tag")?.[1]?.trim() ?? "";
        const { isKnownCurationTag } = await import("@/lib/curation");
        const validTag = rawTag.length >= 1 && rawTag.length <= 40 && isKnownCurationTag(rawTag, true) ? rawTag : null;
        if (entries.length === 1 && entries[0]?.[0] === "tag" && validTag === entries[0][1]) {
          return next();
        }
        const location = validTag ? `/prompts?tag=${encodeURIComponent(validTag)}` : "/prompts";
        return new Response(null, {
          headers: { "Cache-Control": REDIRECT_CACHE_CONTROL, Location: location },
          status: 308,
        });
      },
    },
  },
  validateSearch: (search: Record<string, unknown>): { tag?: string } =>
    typeof search.tag === "string" && search.tag.length > 0 && search.tag.length <= 40 ? { tag: search.tag } : {},
  loaderDeps: ({ search }) => ({ tag: search.tag ?? null }),
  headers: () => ({ "Cache-Control": pageCacheControl(DEPLOY_FROZEN_CDN_SECONDS, DEPLOY_FROZEN_BROWSER_SECONDS) }),
  staleTime: Number.POSITIVE_INFINITY,
  preloadStaleTime: Number.POSITIVE_INFINITY,
  loader: ({ deps }) => ({
    feed: fetchPromptsPage({ data: { limit: CURATION_PAGE_SIZE, offset: 0, tag: deps.tag } }),
    tag: deps.tag,
  }),
  head: () => ({
    links: canonicalLinks("/prompts"),
    meta: [
      { name: "description", content: "陈远收录的提示词原文、中文译文与使用解析，可按标签筛选同类内容。" },
      { title: "提示词｜陈远" },
    ],
  }),
  component: PromptsPage,
});

function PromptsPage() {
  const { feed, tag } = Route.useLoaderData();
  return (
    <FeedPage label="提示词" section="prompts">
      <Await promise={feed}>
        {({ page, tags }) => (
          <TaggedCurationStream initialHasMore={page.hasMore} initialItems={page.items} initialTag={tag} section="prompts" tags={tags} />
        )}
      </Await>
    </FeedPage>
  );
}

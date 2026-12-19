import { Await, createFileRoute } from "@tanstack/react-router";

import { TaggedCurationStream } from "@/components/curation-stream";
import { FeedPage } from "@/components/page-shell";
import { MONTH_PARAM_PATTERN } from "@/lib/archive-atlas-types";
import { CURATION_PAGE_SIZE } from "@/lib/curation-types";
import { canonicalLinks } from "@/lib/metadata";
import { DEPLOY_FROZEN_BROWSER_SECONDS, DEPLOY_FROZEN_CDN_SECONDS, pageCacheControl, REDIRECT_CACHE_CONTROL } from "@/lib/page-cache";
import { fetchCurationFeed } from "@/functions/content";

// 策展投影随部署打包进 data/curation.sqlite，本页读本地库；
// 筛选状态支持 URL（tag / month），详情页点标签或年鉴点月份可回到对应切片。
export const Route = createFileRoute("/curation/")({
  server: {
    handlers: {
      GET: async ({ request, next }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size === 0) return next();
        const entries = [...url.searchParams.entries()];
        const rawTag = entries.find(([key]) => key === "tag")?.[1]?.trim() ?? "";
        const rawMonth = entries.find(([key]) => key === "month")?.[1]?.trim() ?? "";
        const { isKnownCurationTag } = await import("@/lib/curation");
        const validTag = rawTag.length >= 1 && rawTag.length <= 40 && isKnownCurationTag(rawTag, false) ? rawTag : null;
        const validMonth = MONTH_PARAM_PATTERN.test(rawMonth) ? rawMonth : null;
        const canonical = new URLSearchParams();
        if (validTag) canonical.set("tag", validTag);
        if (validMonth) canonical.set("month", validMonth);
        const canonicalSearch = canonical.size > 0 ? `?${canonical.toString()}` : "";
        if (url.search === canonicalSearch) {
          return next();
        }
        return new Response(null, {
          headers: { "Cache-Control": REDIRECT_CACHE_CONTROL, Location: `/curation${canonicalSearch}` },
          status: 308,
        });
      },
    },
  },
  validateSearch: (search: Record<string, unknown>): { month?: string; tag?: string } => ({
    ...(typeof search.tag === "string" && search.tag.length > 0 && search.tag.length <= 40 ? { tag: search.tag } : {}),
    ...(typeof search.month === "string" && MONTH_PARAM_PATTERN.test(search.month) ? { month: search.month } : {}),
  }),
  loaderDeps: ({ search }) => ({ month: search.month ?? null, tag: search.tag ?? null }),
  headers: () => ({ "Cache-Control": pageCacheControl(DEPLOY_FROZEN_CDN_SECONDS, DEPLOY_FROZEN_BROWSER_SECONDS) }),
  staleTime: Number.POSITIVE_INFINITY,
  preloadStaleTime: Number.POSITIVE_INFINITY,
  loader: ({ deps }) => ({
    feed: fetchCurationFeed({ data: { limit: CURATION_PAGE_SIZE, month: deps.month, offset: 0, tag: deps.tag } }),
    month: deps.month,
    tag: deps.tag,
  }),
  head: () => ({
    links: canonicalLinks("/curation"),
    meta: [
      { name: "description", content: "陈远从 X 持续收录并写下策展解析的判断流。" },
      { title: "每日关注｜陈远" },
    ],
  }),
  component: CurationPage,
});

function CurationPage() {
  const { feed, month, tag } = Route.useLoaderData();
  return (
    <FeedPage label="每日关注" section="daily">
      <Await promise={feed}>
        {({ page, tags }) => (
          <TaggedCurationStream
            initialHasMore={page.hasMore}
            initialItems={page.items}
            initialMonth={month}
            initialTag={tag}
            tags={tags}
          />
        )}
      </Await>
    </FeedPage>
  );
}

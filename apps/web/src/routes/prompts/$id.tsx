import { createFileRoute, notFound } from "@tanstack/react-router";

import { PromptEntryLoading } from "@/components/curation-entry-loading";
import { CurationEntryView } from "@/components/curation-entry";
import { buildCurationEntryHead } from "@/components/curation-entry-head";
import { DEPLOY_FROZEN_BROWSER_SECONDS, DEPLOY_FROZEN_CDN_SECONDS, isValidContentId, NEGATIVE_CACHE_CONTROL, pageCacheControl, redirectUnexpectedSearch } from "@/lib/page-cache";
import { fetchCurationEntry } from "@/src/functions/content";

// 提示词详情与 /curation/$id 是同一条公开记录；本路由只放行带「提示词」标签的条目，
// 相邻导航与返回链接都留在提示词集合内。canonical 仍指向 /curation/<id>（见 buildCurationEntryHead）。
export const Route = createFileRoute("/prompts/$id")({
  server: {
    handlers: {
      GET: async ({ params, request, next }) => {
        const redirect = redirectUnexpectedSearch(request);
        if (redirect) return redirect;
        if (!isValidContentId(params.id)) {
          const { setResponseHeader } = await import("@tanstack/react-start/server");
          setResponseHeader("Cache-Control", NEGATIVE_CACHE_CONTROL);
        }
        return next();
      },
    },
  },
  headers: () => ({ "Cache-Control": pageCacheControl(DEPLOY_FROZEN_CDN_SECONDS, DEPLOY_FROZEN_BROWSER_SECONDS) }),
  staleTime: Number.POSITIVE_INFINITY,
  preloadStaleTime: Number.POSITIVE_INFINITY,
  loader: async ({ params }) => {
    if (!isValidContentId(params.id)) throw notFound();
    const entry = await fetchCurationEntry({ data: { context: "prompts", id: params.id } });
    if (!entry) throw notFound();
    return { entry };
  },
  head: ({ loaderData }) => (loaderData ? buildCurationEntryHead({ context: "prompts", entry: loaderData.entry }) : {}),
  pendingComponent: PromptEntryLoading,
  component: PromptEntryPage,
});

function PromptEntryPage() {
  const { entry } = Route.useLoaderData();
  return <CurationEntryView context="prompts" entry={entry} />;
}

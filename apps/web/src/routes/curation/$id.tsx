import { createFileRoute, notFound } from "@tanstack/react-router";

import { CurationEntryLoading } from "@/components/curation-entry-loading";
import { CurationEntryView } from "@/components/curation-entry";
import { buildCurationEntryHead } from "@/components/curation-entry-head";
import { DEPLOY_FROZEN_BROWSER_SECONDS, DEPLOY_FROZEN_CDN_SECONDS, isValidContentId, NEGATIVE_CACHE_CONTROL, pageCacheControl, redirectUnexpectedSearch } from "@/lib/page-cache";
import { fetchCurationEntry } from "@/src/functions/content";

// 注意：板块归属为 curation 的剪报详情；设计板块的同一份条目在 /design/$id。
// 首次访问按需生成，随后五分钟内复用页面结果。
export const Route = createFileRoute("/curation/$id")({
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
    const entry = await fetchCurationEntry({ data: { context: "curation", id: params.id } });
    if (!entry) throw notFound();
    return { entry };
  },
  head: ({ loaderData }) => (loaderData ? buildCurationEntryHead({ context: "curation", entry: loaderData.entry }) : {}),
  pendingComponent: CurationEntryLoading,
  component: CurationEntryPage,
});

function CurationEntryPage() {
  const { entry } = Route.useLoaderData();
  return <CurationEntryView context="curation" entry={entry} />;
}

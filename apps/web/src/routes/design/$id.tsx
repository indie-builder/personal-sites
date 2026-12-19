import { createFileRoute, notFound } from "@tanstack/react-router";

import { DesignEntryLoading } from "@/components/curation-entry-loading";
import { CurationEntryView } from "@/components/curation-entry";
import { buildCurationEntryHead } from "@/components/curation-entry-head";
import { DEPLOY_FROZEN_BROWSER_SECONDS, DEPLOY_FROZEN_CDN_SECONDS, isValidContentId, NEGATIVE_CACHE_CONTROL, pageCacheControl, redirectUnexpectedSearch } from "@/lib/page-cache";
import { fetchCurationEntry } from "@/src/functions/content";

// 迁移前本路由禁止 loading.tsx：设计板块会为 design 状态非 include 的条目抛出
// notFound，旧框架依赖"响应未开始流式"才能返回真实 404。迁移后 loader 在渲染前
// 完整求值，notFound 一定发生在响应头写出之前，加载占位（pendingComponent）与
// 真实 404 不再互斥；e2e/curation-isr.spec.ts 守护此契约。
export const Route = createFileRoute("/design/$id")({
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
    const entry = await fetchCurationEntry({ data: { context: "design", id: params.id } });
    if (!entry) throw notFound();
    return { entry };
  },
  head: ({ loaderData }) => (loaderData ? buildCurationEntryHead({ context: "design", entry: loaderData.entry }) : {}),
  pendingComponent: DesignEntryLoading,
  component: DesignEntryPage,
});

function DesignEntryPage() {
  const { entry } = Route.useLoaderData();
  return <CurationEntryView context="design" entry={entry} />;
}

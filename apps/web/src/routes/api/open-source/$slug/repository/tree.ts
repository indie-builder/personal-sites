import { createFileRoute } from "@tanstack/react-router";

import {
  getGitHubRepositoryTree,
  REPOSITORY_BAD_REQUEST_CACHE_CONTROL,
  repositoryResponse,
} from "@/lib/github-repository.server";

export const Route = createFileRoute("/api/open-source/$slug/repository/tree")({
  server: {
    handlers: {
      GET: ({ request, params }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size > 0) {
          return Response.json(
            { error: "不支持的查询参数。" },
            { status: 400, headers: { "Cache-Control": REPOSITORY_BAD_REQUEST_CACHE_CONTROL } },
          );
        }
        return repositoryResponse(Promise.resolve(params), getGitHubRepositoryTree, "原始仓库", request.signal);
      },
    },
  },
});

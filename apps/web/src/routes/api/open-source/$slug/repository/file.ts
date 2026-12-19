import { createFileRoute } from "@tanstack/react-router";

import {
  getGitHubRepositoryFile,
  REPOSITORY_BAD_REQUEST_CACHE_CONTROL,
  repositoryResponse,
} from "@/lib/github-repository.server";

export const Route = createFileRoute("/api/open-source/$slug/repository/file")({
  server: {
    handlers: {
      GET: ({ request, params }) => {
        const url = URL.parse(request.url);
        const entries = url ? [...url.searchParams.entries()] : [];
        if (entries.length !== 1 || entries[0]?.[0] !== "path") {
          const message = entries.length === 0 ? "缺少文件路径。" : "不支持的查询参数。";
          return Response.json(
            { error: message },
            { status: 400, headers: { "Cache-Control": REPOSITORY_BAD_REQUEST_CACHE_CONTROL } },
          );
        }
        const path = entries[0][1];
        if (!path) {
          return Response.json(
            { error: "缺少文件路径。" },
            { status: 400, headers: { "Cache-Control": REPOSITORY_BAD_REQUEST_CACHE_CONTROL } },
          );
        }

        return repositoryResponse(
          Promise.resolve(params),
          (slug) => getGitHubRepositoryFile(slug, path),
          "原始文件",
          request.signal,
        );
      },
    },
  },
});

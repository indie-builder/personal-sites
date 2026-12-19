import { createFileRoute } from "@tanstack/react-router";

import { getAiNewsArchive } from "@/lib/ai-news-archive.server";
import { archiveMetadata } from "@site/public-data/ai-news/archive.mjs";

export const Route = createFileRoute("/api/health/ai-news/archive")({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (new URL(request.url).searchParams.size > 0) {
          return Response.json(
            { error: "Unsupported query parameters." },
            { status: 400, headers: { "Cache-Control": "public, s-maxage=60" } },
          );
        }
        const metadata = archiveMetadata(getAiNewsArchive());
        return Response.json(metadata, {
          status: metadata ? 200 : 503,
          headers: {
            "Cache-Control": metadata ? "public, s-maxage=300, stale-while-revalidate=600" : "no-store",
          },
        });
      },
    },
  },
});

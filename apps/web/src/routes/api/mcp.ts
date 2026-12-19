import { createFileRoute } from "@tanstack/react-router";
import { Effect, Result, Schema } from "effect";

import { NEGATIVE_CACHE_CONTROL } from "@/lib/page-cache";
import {
  handleMcpRequest,
  listMcpTools,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
} from "@/lib/public-mcp.server";

const MAX_MCP_BODY_BYTES = 16_384;
const DISCOVERY_CACHE_CONTROL = "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";
const JSON_RPC_PARSE_ERROR = -32700;
const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_INTERNAL_ERROR = -32603;

const decodeJsonText = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));

function mcpErrorResponse(code: number, message: string, status: number) {
  return Response.json(
    {
      error: { code, message },
      id: null,
      jsonrpc: "2.0",
    },
    {
      headers: { "Cache-Control": "no-store" },
      status,
    },
  );
}

export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const url = URL.parse(request.url);
        if (!url || url.searchParams.size > 0) {
          return Response.json(
            { error: "MCP 发现端点不接受查询参数。" },
            { headers: { "Cache-Control": NEGATIVE_CACHE_CONTROL }, status: 400 },
          );
        }
        return Response.json(
          {
            endpoint: "/api/mcp",
            name: MCP_SERVER_INFO.name,
            protocolVersion: MCP_PROTOCOL_VERSION,
            readOnly: true,
            tools: listMcpTools(),
            version: MCP_SERVER_INFO.version,
          },
          { headers: { "Cache-Control": DISCOVERY_CACHE_CONTROL } },
        );
      },
      POST: async ({ request }) => {
        const contentLength = Number(request.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > MAX_MCP_BODY_BYTES) {
          return mcpErrorResponse(JSON_RPC_INVALID_REQUEST, "Request body exceeds 16384 bytes.", 413);
        }

        const rawText = await request.text().catch(() => null);
        if (request.signal.aborted) return new Response(null, { status: 499 });
        if (rawText === null) {
          return mcpErrorResponse(JSON_RPC_PARSE_ERROR, "Parse error: unable to read request body.", 400);
        }
        if (Buffer.byteLength(rawText, "utf8") > MAX_MCP_BODY_BYTES) {
          return mcpErrorResponse(JSON_RPC_INVALID_REQUEST, "Request body exceeds 16384 bytes.", 413);
        }

        const parsed = decodeJsonText(rawText);
        if (Result.isFailure(parsed)) {
          return mcpErrorResponse(JSON_RPC_PARSE_ERROR, "Parse error: invalid JSON.", 400);
        }

        try {
          const response = await Effect.runPromise(handleMcpRequest(parsed.success), {
            signal: request.signal,
          });
          if (request.signal.aborted) return new Response(null, { status: 499 });
          if (response === null) {
            return new Response(null, {
              headers: { "Cache-Control": "no-store" },
              status: 202,
            });
          }
          return Response.json(response, {
            headers: { "Cache-Control": "no-store" },
            status: 200,
          });
        } catch (error) {
          if (request.signal.aborted) return new Response(null, { status: 499 });
          console.error("Public MCP request failed", error);
          return mcpErrorResponse(JSON_RPC_INTERNAL_ERROR, "Internal error.", 500);
        }
      },
    },
  },
});

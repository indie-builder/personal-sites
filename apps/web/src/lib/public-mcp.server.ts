import { OperationError } from "@site/effect";
import "@tanstack/react-start/server-only";

import { Effect, Result, Schema } from "effect";

import { getArchiveAtlas } from "@/lib/archive-atlas.server";
import { findCurationItem, getCurationTags, getPromptsCurationPage, PROMPT_TAG } from "@/lib/curation";
import { getOpenSourceEntry, getOpenSourceListEntries } from "@/lib/open-source";
import { SAFE_ID_PATTERN } from "@/lib/page-cache";
import { findRelatedClippingsForCuration } from "@/lib/related-clippings.server";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import { searchSiteArchive } from "@/lib/site-search.server";
import {
  SITE_SEARCH_DEFAULT_LIMIT,
  SITE_SEARCH_MAX_QUERY_LENGTH,
  SITE_SEARCH_SCOPES,
} from "@/lib/site-search-types";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_INFO = {
  name: "default-coder-archive",
  title: SITE_NAME,
  version: "1.0.0",
} as const;

const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INVALID_PARAMS = -32602;

const MAX_TOOL_LIMIT = 20;
const MAX_PROMPTS_OFFSET = 1_000;
const MAX_TAG_LENGTH = 40;
const STRICT_DECODE_OPTIONS = { onExcessProperty: "error" } as const;

type JsonRpcId = string | number | null;

type McpJsonRpcSuccess = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: Record<string, unknown>;
};

type McpJsonRpcError = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
  };
};

export type McpJsonRpcResponse = McpJsonRpcSuccess | McpJsonRpcError;

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: true;
    destructiveHint: false;
    idempotentHint: true;
  };
};

const jsonRpcIdSchema = Schema.Union([
  Schema.String,
  Schema.Number.check(Schema.isFinite()),
  Schema.Null,
]);

const jsonRpcEnvelopeSchema = Schema.Struct({
  id: Schema.optional(jsonRpcIdSchema),
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.String.check(Schema.isMinLength(1)),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const toolCallParamsSchema = Schema.Struct({
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  name: Schema.String.check(Schema.isMinLength(1)),
});

const searchArchiveArgsSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(MAX_TOOL_LIMIT)),
  ),
  query: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(SITE_SEARCH_MAX_QUERY_LENGTH)),
  scope: Schema.optional(Schema.Literals(SITE_SEARCH_SCOPES)),
});

const getCurationItemArgsSchema = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(SAFE_ID_PATTERN)),
});

const listPromptsArgsSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(MAX_TOOL_LIMIT)),
  ),
  offset: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(MAX_PROMPTS_OFFSET),
    ),
  ),
  tag: Schema.optional(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_TAG_LENGTH))),
});

const getOpenSourceReviewArgsSchema = Schema.Struct({
  slug: Schema.optional(Schema.String.check(Schema.isPattern(SAFE_ID_PATTERN))),
});

const decodeJsonRpcId = Schema.decodeUnknownResult(jsonRpcIdSchema);
const decodeJsonRpcEnvelope = Schema.decodeUnknownResult(jsonRpcEnvelopeSchema);
const decodeToolCallParams = Schema.decodeUnknownResult(toolCallParamsSchema);
const decodeSearchArchiveArgs = Schema.decodeUnknownResult(searchArchiveArgsSchema);
const decodeGetCurationItemArgs = Schema.decodeUnknownResult(getCurationItemArgsSchema);
const decodeListPromptsArgs = Schema.decodeUnknownResult(listPromptsArgsSchema);
const decodeGetOpenSourceReviewArgs = Schema.decodeUnknownResult(getOpenSourceReviewArgsSchema);

const READ_ONLY_ANNOTATIONS = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    annotations: READ_ONLY_ANNOTATIONS,
    description: "Search across all public archive sections (AI news, daily curation, prompts, design, douyin, open source). 跨板块检索全部公开归档内容。",
    inputSchema: {
      additionalProperties: false,
      properties: {
        limit: {
          default: SITE_SEARCH_DEFAULT_LIMIT,
          description: "Maximum number of search hits (1-20). 最大返回条数（1-20）。",
          maximum: MAX_TOOL_LIMIT,
          minimum: 1,
          type: "integer",
        },
        query: {
          description: "Search query string (1-100 chars). 检索关键词或短语（1-100 字符）。",
          maxLength: SITE_SEARCH_MAX_QUERY_LENGTH,
          minLength: 1,
          type: "string",
        },
        scope: {
          default: "all",
          description: "Optional archive scope filter. 可选检索范围过滤。",
          enum: [...SITE_SEARCH_SCOPES],
          type: "string",
        },
      },
      required: ["query"],
      type: "object",
    },
    name: "search_archive",
  },
  {
    annotations: READ_ONLY_ANNOTATIONS,
    description: "Get a single published curation item by ID together with related clippings. 按 ID 读取单条公开策展详情及关联条目。",
    inputSchema: {
      additionalProperties: false,
      properties: {
        id: {
          description: "Published curation item ID matching ^[A-Za-z0-9_-]{1,64}$. 公开策展条目 ID。",
          maxLength: 64,
          minLength: 1,
          pattern: SAFE_ID_PATTERN.source,
          type: "string",
        },
      },
      required: ["id"],
      type: "object",
    },
    name: "get_curation_item",
  },
  {
    annotations: READ_ONLY_ANNOTATIONS,
    description: "List published prompt curation items with optional tag filter and pagination, plus available prompt tags. 分页列出提示词条目及可用标签。",
    inputSchema: {
      additionalProperties: false,
      properties: {
        limit: {
          default: MAX_TOOL_LIMIT,
          description: "Page size (1-20). 每页条数（1-20）。",
          maximum: MAX_TOOL_LIMIT,
          minimum: 1,
          type: "integer",
        },
        offset: {
          default: 0,
          description: "Pagination offset (0-1000). 分页偏移量（0-1000）。",
          maximum: MAX_PROMPTS_OFFSET,
          minimum: 0,
          type: "integer",
        },
        tag: {
          description: "Optional published prompt sub-tag filter (1-40 chars). 可选提示词子标签过滤。",
          maxLength: MAX_TAG_LENGTH,
          minLength: 1,
          type: "string",
        },
      },
      type: "object",
    },
    name: "list_prompts",
  },
  {
    annotations: READ_ONLY_ANNOTATIONS,
    description: "List curated open-source repository reviews, or fetch a full review when slug is provided. 列出开源项目判读，或在指定 slug 时返回全文判读。",
    inputSchema: {
      additionalProperties: false,
      properties: {
        slug: {
          description: "Optional open-source review slug matching ^[A-Za-z0-9_-]{1,64}$. 可选开源判读 slug。",
          maxLength: 64,
          minLength: 1,
          pattern: SAFE_ID_PATTERN.source,
          type: "string",
        },
      },
      type: "object",
    },
    name: "get_open_source_review",
  },
  {
    annotations: READ_ONLY_ANNOTATIONS,
    description: "Return archive totals, monthly distribution, top tags, and tag-by-month matrix. 读取归档年鉴统计（总量、月度分布、高频标签与矩阵）。",
    inputSchema: {
      additionalProperties: false,
      properties: {},
      type: "object",
    },
    name: "get_archive_atlas",
  },
];

export function listMcpTools(): McpToolDefinition[] {
  return MCP_TOOLS.map((tool) => ({
    ...tool,
    annotations: { ...tool.annotations },
    inputSchema: { ...tool.inputSchema },
  }));
}

function jsonRpcResult(id: JsonRpcId, result: Record<string, unknown>): McpJsonRpcSuccess {
  return { id, jsonrpc: "2.0", result };
}

function jsonRpcError(id: JsonRpcId, code: number, message: string): McpJsonRpcError {
  return { error: { code, message }, id, jsonrpc: "2.0" };
}

function toolSuccess(id: JsonRpcId, payload: Record<string, unknown>): McpJsonRpcSuccess {
  return jsonRpcResult(id, {
    content: [{ text: JSON.stringify(payload, null, 2), type: "text" }],
    structuredContent: payload,
  });
}

function toolError(id: JsonRpcId, message: string): McpJsonRpcSuccess {
  return jsonRpcResult(id, {
    content: [{ text: message, type: "text" }],
    isError: true,
  });
}

function extractResponseId(rawBody: unknown): JsonRpcId {
  if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody) || !("id" in rawBody)) {
    return null;
  }
  const parsed = decodeJsonRpcId(rawBody.id);
  return Result.isSuccess(parsed) ? parsed.success : null;
}

function runToolCall(
  id: JsonRpcId,
  name: string,
  rawArgs: Record<string, unknown>,
): Effect.Effect<McpJsonRpcResponse, OperationError> {
  switch (name) {
    case "search_archive": {
      const parsed = decodeSearchArchiveArgs(rawArgs, STRICT_DECODE_OPTIONS);
      if (Result.isFailure(parsed)) {
        return Effect.succeed(toolError(id, "Invalid arguments for search_archive."));
      }
      return searchSiteArchive(parsed.success).pipe(Effect.map((result) => toolSuccess(id, result)));
    }
    case "get_curation_item": {
      const parsed = decodeGetCurationItemArgs(rawArgs, STRICT_DECODE_OPTIONS);
      if (Result.isFailure(parsed)) {
        return Effect.succeed(toolError(id, "Invalid arguments for get_curation_item."));
      }
      const itemId = parsed.success.id;
      return Effect.gen(function* () {
        const item = yield* findCurationItem(itemId);
        if (!item) {
          return toolError(id, `Curation item not found: ${itemId}`);
        }
        const related = yield* findRelatedClippingsForCuration(itemId);
        const encodedId = encodeURIComponent(item.id);
        const href = item.source.platform === "douyin"
          ? `/curation/${encodedId}`
          : item.tags.includes(PROMPT_TAG)
            ? `/prompts/${encodedId}`
            : item.design?.status === "include"
              ? `/design/${encodedId}`
              : `/curation/${encodedId}`;
        return toolSuccess(id, {
          item,
          related,
          url: `${SITE_URL}${href}`,
        });
      });
    }
    case "list_prompts": {
      const parsed = decodeListPromptsArgs(rawArgs, STRICT_DECODE_OPTIONS);
      if (Result.isFailure(parsed)) {
        return Effect.succeed(toolError(id, "Invalid arguments for list_prompts."));
      }
      const offset = parsed.success.offset ?? 0;
      const limit = parsed.success.limit ?? MAX_TOOL_LIMIT;
      const tag = parsed.success.tag ?? null;
      return Effect.gen(function* () {
        const [page, tags] = yield* Effect.all(
          [getPromptsCurationPage(offset, limit, tag), getCurationTags(true)],
          { concurrency: 2 },
        );
        return toolSuccess(id, {
          hasMore: page.hasMore,
          items: page.items,
          limit,
          offset,
          tag,
          tags,
          url: `${SITE_URL}/prompts`,
        });
      }).pipe(
        Effect.mapError((error) =>
          error instanceof OperationError ? error : new OperationError("curation.page", error),
        ),
      );
    }
    case "get_open_source_review": {
      const parsed = decodeGetOpenSourceReviewArgs(rawArgs, STRICT_DECODE_OPTIONS);
      if (Result.isFailure(parsed)) {
        return Effect.succeed(toolError(id, "Invalid arguments for get_open_source_review."));
      }
      const { slug } = parsed.success;
      if (slug !== undefined) {
        return getOpenSourceEntry(slug).pipe(
          Effect.map((entry) =>
            entry
              ? toolSuccess(id, {
                  entry,
                  url: `${SITE_URL}/open-source/${encodeURIComponent(entry.slug)}`,
                })
              : toolError(id, `Open-source review not found: ${slug}`),
          ),
        );
      }
      return getOpenSourceListEntries().pipe(
        Effect.map((items) =>
          toolSuccess(id, {
            items,
            total: items.length,
            url: `${SITE_URL}/open-source`,
          }),
        ),
      );
    }
    case "get_archive_atlas": {
      if (Object.keys(rawArgs).length > 0) {
        return Effect.succeed(toolError(id, "Invalid arguments for get_archive_atlas."));
      }
      return getArchiveAtlas().pipe(Effect.map((atlas) => toolSuccess(id, atlas)));
    }
    default:
      return Effect.succeed(jsonRpcError(id, JSON_RPC_INVALID_PARAMS, `Unknown tool: ${name}`));
  }
}

export function handleMcpRequest(rawBody: unknown): Effect.Effect<McpJsonRpcResponse | null, OperationError> {
  const envelope = decodeJsonRpcEnvelope(rawBody);
  if (Result.isFailure(envelope)) {
    return Effect.succeed(jsonRpcError(extractResponseId(rawBody), JSON_RPC_INVALID_REQUEST, "Invalid Request"));
  }

  const { method, params } = envelope.success;
  const id = envelope.success.id ?? null;

  switch (method) {
    case "initialize":
      return Effect.succeed(
        jsonRpcResult(id, {
          capabilities: { tools: {} },
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: MCP_SERVER_INFO,
        }),
      );
    case "notifications/initialized":
      return Effect.succeed(null);
    case "ping":
      return Effect.succeed(jsonRpcResult(id, {}));
    case "tools/list":
      return Effect.succeed(jsonRpcResult(id, { tools: listMcpTools() }));
    case "tools/call": {
      const parsedParams = decodeToolCallParams(params);
      if (Result.isFailure(parsedParams)) {
        return Effect.succeed(jsonRpcError(id, JSON_RPC_INVALID_PARAMS, "Invalid params for tools/call."));
      }
      return runToolCall(id, parsedParams.success.name, parsedParams.success.arguments ?? {});
    }
    default:
      return Effect.succeed(jsonRpcError(id, JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${method}`));
  }
}

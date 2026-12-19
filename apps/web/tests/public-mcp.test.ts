import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server-only", () => ({}));

const { getCurationPage, getPromptsCurationPage, PROMPT_TAG } = await import("../src/lib/curation");
const { getOpenSourceListEntries } = await import("../src/lib/open-source");
const { MCP_PROTOCOL_VERSION, MCP_SERVER_INFO } = await import("../src/lib/public-mcp.server");
const { Route } = await import("../src/routes/api/mcp");

const handlers = Route.options.server!.handlers as {
  GET: (ctx: { request: Request }) => Response | Promise<Response>;
  POST: (ctx: { request: Request }) => Response | Promise<Response>;
};

function postMcp(body: unknown, headers?: HeadersInit) {
  return handlers.POST({
    request: new Request("http://localhost/api/mcp", {
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      method: "POST",
    }),
  });
}

describe("/api/mcp", () => {
  const savedSupabaseUrl = process.env.SUPABASE_URL;
  const savedSupabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;

  beforeEach(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
  });

  afterEach(() => {
    if (savedSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = savedSupabaseUrl;
    if (savedSupabaseKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = savedSupabaseKey;
  });

  it("serves GET discovery metadata and rejects query params with 400", async () => {
    const response = await handlers.GET({ request: new Request("http://localhost/api/mcp") });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=60, s-maxage=300, stale-while-revalidate=86400",
    );
    const payload = await response.json();
    expect(payload.name).toBe(MCP_SERVER_INFO.name);
    expect(payload.version).toBe(MCP_SERVER_INFO.version);
    expect(payload.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(payload.readOnly).toBe(true);
    expect(payload.endpoint).toBe("/api/mcp");
    expect(payload.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "search_archive",
      "get_curation_item",
      "list_prompts",
      "get_open_source_review",
      "get_archive_atlas",
    ]);

    const bad = await handlers.GET({ request: new Request("http://localhost/api/mcp?foo=bar") });
    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control")).toBe("public, s-maxage=60");
  });

  it("handles initialize, notifications/initialized, ping, and tools/list", async () => {
    const init = await postMcp({ id: 1, jsonrpc: "2.0", method: "initialize", params: {} });
    expect(init.status).toBe(200);
    expect(init.headers.get("cache-control")).toBe("no-store");
    expect(await init.json()).toEqual({
      id: 1,
      jsonrpc: "2.0",
      result: {
        capabilities: { tools: {} },
        protocolVersion: MCP_PROTOCOL_VERSION,
        serverInfo: MCP_SERVER_INFO,
      },
    });

    const notified = await postMcp({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notified.status).toBe(202);
    expect(await notified.text()).toBe("");

    const ping = await postMcp({ id: "ping-1", jsonrpc: "2.0", method: "ping" });
    expect(ping.status).toBe(200);
    expect(await ping.json()).toEqual({ id: "ping-1", jsonrpc: "2.0", result: {} });

    const listed = await postMcp({ id: 2, jsonrpc: "2.0", method: "tools/list" });
    expect(listed.status).toBe(200);
    const listedBody = await listed.json();
    expect(listedBody.result.tools).toHaveLength(5);
    for (const tool of listedBody.result.tools) {
      expect(typeof tool.description).toBe("string");
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.annotations.readOnlyHint).toBe(true);
    }
  });

  it("executes all 5 read-only tools against local sqlite archives", async () => {
    const [curationPage, promptsPage, openSourceEntries] = await Promise.all([
      Effect.runPromise(getCurationPage(0, 5)),
      Effect.runPromise(getPromptsCurationPage(0, 5)),
      Effect.runPromise(getOpenSourceListEntries()),
    ]);
    const curationTarget = curationPage.items[0]!;
    const openSourceTarget = openSourceEntries[0]!;
    expect(promptsPage.items.length).toBeGreaterThan(0);

    const searchRes = await postMcp({
      id: 10,
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        arguments: { limit: 5, query: "ai", scope: "open-source" },
        name: "search_archive",
      },
    });
    expect(searchRes.status).toBe(200);
    const searchJson = await searchRes.json();
    expect(searchJson.result.isError).toBeUndefined();
    expect(searchJson.result.structuredContent.scope).toBe("open-source");
    expect(searchJson.result.structuredContent.items.length).toBeLessThanOrEqual(5);
    expect(JSON.parse(searchJson.result.content[0].text)).toEqual(searchJson.result.structuredContent);

    const itemRes = await postMcp({
      id: 11,
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        arguments: { id: curationTarget.id },
        name: "get_curation_item",
      },
    });
    const itemJson = await itemRes.json();
    expect(itemJson.result.structuredContent.item.id).toBe(curationTarget.id);
    expect(Array.isArray(itemJson.result.structuredContent.related)).toBe(true);
    expect(itemJson.result.structuredContent.url).toContain(encodeURIComponent(curationTarget.id));

    const promptsRes = await postMcp({
      id: 12,
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        arguments: { limit: 5, offset: 0 },
        name: "list_prompts",
      },
    });
    const promptsJson = await promptsRes.json();
    expect(promptsJson.result.structuredContent.items.length).toBeGreaterThan(0);
    expect(promptsJson.result.structuredContent.items.length).toBeLessThanOrEqual(5);
    expect(
      promptsJson.result.structuredContent.items.every((item: { tags: string[] }) => item.tags.includes(PROMPT_TAG)),
    ).toBe(true);
    expect(Array.isArray(promptsJson.result.structuredContent.tags)).toBe(true);

    const osListRes = await postMcp({
      id: 13,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "get_open_source_review" },
    });
    const osListJson = await osListRes.json();
    expect(osListJson.result.structuredContent.items.length).toBe(openSourceEntries.length);

    const osDetailRes = await postMcp({
      id: 14,
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        arguments: { slug: openSourceTarget.slug },
        name: "get_open_source_review",
      },
    });
    const osDetailJson = await osDetailRes.json();
    expect(osDetailJson.result.structuredContent.entry.slug).toBe(openSourceTarget.slug);

    const atlasRes = await postMcp({
      id: 15,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: {}, name: "get_archive_atlas" },
    });
    const atlasJson = await atlasRes.json();
    expect(atlasJson.result.structuredContent.totals.all).toBeGreaterThan(0);
    expect(atlasJson.result.structuredContent.months.length).toBeGreaterThan(0);
  });

  it("returns JSON-RPC and MCP tool errors for unknown methods, unknown tools, and invalid params", async () => {
    const unknownMethod = await postMcp({ id: 20, jsonrpc: "2.0", method: "resources/list" });
    expect((await unknownMethod.json()).error.code).toBe(-32601);

    const badEnvelope = await postMcp({ id: 21, jsonrpc: "1.0", method: "ping" });
    expect((await badEnvelope.json()).error.code).toBe(-32600);

    const badArray = await postMcp([]);
    expect((await badArray.json()).error.code).toBe(-32600);

    const unknownTool = await postMcp({
      id: 22,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "delete_archive" },
    });
    expect((await unknownTool.json()).error.code).toBe(-32602);

    const badToolParams = await postMcp({
      id: 23,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: "oops" },
    });
    expect((await badToolParams.json()).error.code).toBe(-32602);

    const badSearchArgs = await postMcp({
      id: 24,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { limit: 99, query: "ai" }, name: "search_archive" },
    });
    expect((await badSearchArgs.json()).result.isError).toBe(true);

    const badCurationId = await postMcp({
      id: 25,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { id: "../secret" }, name: "get_curation_item" },
    });
    expect((await badCurationId.json()).result.isError).toBe(true);

    const extraAtlasArg = await postMcp({
      id: 26,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { extra: true }, name: "get_archive_atlas" },
    });
    expect((await extraAtlasArg.json()).result.isError).toBe(true);
  });

  it("rejects invalid JSON with -32700 (400) and oversized bodies with 413", async () => {
    const invalidJson = await postMcp("{not valid json");
    expect(invalidJson.status).toBe(400);
    expect(invalidJson.headers.get("cache-control")).toBe("no-store");
    expect((await invalidJson.json()).error.code).toBe(-32700);

    const oversized = await postMcp(
      JSON.stringify({ id: 30, jsonrpc: "2.0", method: "ping", params: { pad: "x".repeat(17_000) } }),
    );
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get("cache-control")).toBe("no-store");

    const oversizedHeader = await postMcp(
      { id: 31, jsonrpc: "2.0", method: "ping" },
      { "content-length": "20000" },
    );
    expect(oversizedHeader.status).toBe(413);
  });

  it("returns 499 when the request is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const response = await handlers.POST({
      request: new Request("http://localhost/api/mcp", {
        body: JSON.stringify({ id: 40, jsonrpc: "2.0", method: "ping" }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
        signal: controller.signal,
      }),
    });
    expect(response.status).toBe(499);
  });
});

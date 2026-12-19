import { Effect } from "effect";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildSyncRows, fetchFeed, stripEmoji, syncAiNews, toPublicAiNewsItem } from "../src/ai-news/sync.mjs";

function abortableFake(value) {
  return new Proxy(value, {
    get(target, key) {
      if (key === "abortSignal") return () => abortableFake(target);
      const member = target[key];
      if (typeof member !== "function") return member;
      if (key === "then") return member.bind(target);
      return (...args) => abortableFake(member.apply(target, args));
    },
  });
}

const upstreamItem = {
  category: "ai-models",
  id: "cmssv94cg0h4mroffsb9e7a88",
  links: {
    aihot: "https://upstream.example/items/cmssv94cg0h4mroffsb9e7a88",
    original: "https://mp.weixin.qq.com/s/example",
  },
  publishedAt: "2026-08-14T11:25:29.000Z",
  reason: "长程智能体方向值得关注。",
  score: 79,
  source: { name: "公众号：小红书技术（dots.llm）" },
  summary: "小红书技术开源 dots3-note Preview。",
  title: "dots3-note Preview 开源",
};

function makeUpstreamItem(id) {
  return { ...upstreamItem, id, links: { original: `https://example.com/${id}` } };
}

// 内存版公开表，并在每次写操作后取样 selected 集合：`observed` 就是同步期间对外可读的中间态序列，
// `flagWrites` 记录对 selected 标记的写操作目标。
function createSelectedFlagProbe(initialRows, { failFlagWrite = false } = {}) {
  const store = new Map(initialRows.map((row) => [row.id, { ...row }]));
  const observed = [];
  const flagWrites = [];
  const selectedIds = () =>
    [...store.values()]
      .filter((row) => row.selected)
      .map((row) => row.id)
      .sort();
  const snapshot = () => observed.push(selectedIds());

  const publicTable = {
    select: () => ({
      eq: async (column, value) => {
        snapshot();
        return {
          data: [...store.values()].filter((row) => row[column] === value).map((row) => ({ id: row.id })),
          error: null,
        };
      },
    }),
    upsert: async (rows) => {
      for (const row of rows) store.set(row.id, { ...store.get(row.id), ...row });
      snapshot();
      return { error: null };
    },
    update: (patch) => ({
      eq: (column, value) => ({
        not: async (_column, _op, listLiteral) => {
          const excluded = new Set(
            listLiteral
              .replace(/^\(|\)$/g, "")
              .split(",")
              .filter(Boolean),
          );
          flagWrites.push({ op: "not-in", excluded: [...excluded].sort() });
          for (const row of store.values()) {
            if (row[column] === value && !excluded.has(row.id)) Object.assign(row, patch);
          }
          snapshot();
          return { error: null };
        },
      }),
      in: async (_column, ids) => {
        flagWrites.push({ op: "in", ids: [...ids].sort() });
        if (failFlagWrite) return { error: { message: "模拟写入失败" } };
        for (const id of ids) {
          const row = store.get(id);
          if (row) Object.assign(row, patch);
        }
        snapshot();
        return { error: null };
      },
    }),
    delete: () => ({ or: async () => ({ error: null }) }),
  };
  const inertTable = {
    delete: () => ({ or: async () => ({ error: null }) }),
    select: () => ({ eq: async () => ({ data: [], error: null }) }),
    upsert: async () => ({ error: null }),
  };

  return {
    client: abortableFake({ from: (table) => (table === "ai_news_public_items" ? publicTable : inertTable) }),
    flagWrites,
    observed,
    selectedIds,
  };
}

describe("ai news sync", () => {
  const availableStateStore = () => ({
    acquire: () => Effect.succeed({ acquired: true, etags: {}, token: {} }),
    assertOwned: () => Effect.void,
    fail: () => Effect.void,
    succeed: () => Effect.void,
  });

  it("projects upstream items to public content without upstream links", () => {
    assert.deepEqual(toPublicAiNewsItem(upstreamItem), {
      category: "ai-models",
      id: "cmssv94cg0h4mroffsb9e7a88",
      publishedAt: "2026-08-14T11:25:29.000Z",
      reason: "长程智能体方向值得关注。",
      score: 79,
      sourceName: "公众号：小红书技术（dots.llm）",
      summary: "小红书技术开源 dots3-note Preview。",
      title: "dots3-note Preview 开源",
      url: "https://mp.weixin.qq.com/s/example",
    });
  });

  it("drops items without a valid http(s) original link or title from the public projection", () => {
    assert.equal(toPublicAiNewsItem({ ...upstreamItem, links: {} }), null);
    assert.equal(toPublicAiNewsItem({ ...upstreamItem, links: { original: "javascript:alert(1)" } }), null);
    assert.equal(toPublicAiNewsItem({ ...upstreamItem, links: { original: "data:text/html,hi" } }), null);
    assert.equal(toPublicAiNewsItem({ ...upstreamItem, links: { original: "file:///etc/passwd" } }), null);
    assert.equal(toPublicAiNewsItem({ ...upstreamItem, title: "" }), null);
    assert.equal(toPublicAiNewsItem(null), null);
  });

  it("normalizes missing optional fields", () => {
    const item = toPublicAiNewsItem({
      id: "x",
      links: { original: "https://x.com/example" },
      summary: null,
      title: "只有标题",
    });
    assert.equal(item.summary, "");
    assert.equal(item.reason, "");
    assert.equal(item.score, null);
    assert.equal(item.publishedAt, null);
  });

  it("builds private and public rows, marking the selected feed", () => {
    const { privateRows, publicRows } = buildSyncRows([upstreamItem], "selected", "2026-08-14T13:00:00.000Z");
    assert.equal(privateRows.length, 1);
    assert.deepEqual(privateRows[0].feeds, ["selected"]);
    assert.equal(privateRows[0].raw_payload.id, upstreamItem.id);
    assert.equal(privateRows[0].synced_at, "2026-08-14T13:00:00.000Z");
    assert.equal(publicRows.length, 1);
    assert.equal(publicRows[0].selected, true);
    assert.equal(publicRows[0].content.url, "https://mp.weixin.qq.com/s/example");

    // all feed 不得携带 selected 列，否则 upsert 会抹掉同 id 行的精选标记。
    const allFeed = buildSyncRows([upstreamItem], "all", "2026-08-14T13:00:00.000Z");
    assert.equal("selected" in allFeed.publicRows[0], false);
  });

  it("keeps non-public items out of the public rows but in the private backup", () => {
    const noOriginal = { ...upstreamItem, id: "no-original", links: {} };
    const { privateRows, publicRows } = buildSyncRows([noOriginal], "all", "2026-08-14T13:00:00.000Z");
    assert.equal(privateRows.length, 1);
    assert.equal(publicRows.length, 0);
  });

  it("fetchFeed paginates with page.nextCursor until hasMore is false", async () => {
    const requested = [];
    const fetchImpl = async (url) => {
      requested.push(url);
      const cursor = new URL(url).searchParams.get("cursor");
      if (!cursor) {
        return new Response(
          JSON.stringify({
            items: [{ id: "a" }],
            page: { count: 1, hasMore: true, nextCursor: "cursor-2" },
          }),
          { headers: { etag: 'W/"v1"' }, status: 200 },
        );
      }
      assert.equal(cursor, "cursor-2");
      return new Response(
        JSON.stringify({
          items: [{ id: "b" }],
          page: { count: 1, hasMore: false, nextCursor: null },
        }),
        { status: 200 },
      );
    };
    const feed = await Effect.runPromise(fetchFeed("all", { fetchImpl, window: "7d" }));
    assert.equal(feed.changed, true);
    assert.deepEqual(
      feed.items.map((item) => item.id),
      ["a", "b"],
    );
    assert.equal(feed.etag, 'W/"v1"');
    assert.equal(requested.length, 2);
    assert.match(requested[0], /window=7d/);
  });

  it("fetchFeed short-circuits on 304 with the stored etag", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push(init.headers["if-none-match"]);
      return new Response(null, { status: 304 });
    };
    const feed = await Effect.runPromise(fetchFeed("selected", { etag: 'W/"old"', fetchImpl }));
    assert.deepEqual(feed, { changed: false, items: [] });
    assert.deepEqual(seen, ['W/"old"']);
  });

  it("fetchFeed rejects oversized upstream page responses", async () => {
    const fetchImpl = async () =>
      new Response("{}", { headers: { "content-length": String(10 * 1024 * 1024) }, status: 200 });
    const exit = await Effect.runPromiseExit(fetchFeed("all", { fetchImpl }));
    assert.equal(exit._tag, "Failure");
  });

  it("strips leftover emoji from upstream copy in the public projection", () => {
    assert.equal(stripEmoji("发布新模型 🚀🎉 性能提升 ⚡️"), "发布新模型 性能提升");
    assert.equal(stripEmoji("持续增长 📈。下一步：扩大访问"), "持续增长。下一步：扩大访问");
    assert.equal(stripEmoji("没有 emoji 的文本"), "没有 emoji 的文本");
    const item = toPublicAiNewsItem({
      ...upstreamItem,
      summary: "开源新模型 ✨，性能提升 50% 🎉",
    });
    assert.equal(item.summary, "开源新模型，性能提升 50%");
  });

  it("syncAiNews resets stale selected flags before marking the current feed", async () => {
    const makeItem = (id) => ({
      ...upstreamItem,
      id,
      links: { original: `https://example.com/${id}` },
    });
    const feedByMode = {
      all: [makeItem("fresh-z")],
      selected: [makeItem("keep-x"), makeItem("fresh-z")],
    };
    const fetchImpl = async (url) => {
      const mode = new URL(url).searchParams.get("mode");
      return new Response(
        JSON.stringify({
          items: feedByMode[mode],
          page: {
            count: feedByMode[mode].length,
            hasMore: false,
            nextCursor: null,
          },
        }),
        { status: 200 },
      );
    };

    // 内存版公开投影：stale-y 是已掉出精选 feed 且不在本轮 24h 窗口里的旧精选。
    const store = new Map([
      ["keep-x", { id: "keep-x", selected: false }],
      ["stale-y", { id: "stale-y", selected: true }],
    ]);
    const fakeTable = {
      select: () => ({
        eq: async (column, value) => ({
          data: [...store.values()].filter((row) => row[column] === value).map((row) => ({ id: row.id })),
          error: null,
        }),
      }),
      upsert: async (rows) => {
        for (const row of rows) store.set(row.id, { ...store.get(row.id), ...row });
        return { error: null };
      },
      update: (patch) => ({
        eq: (column, value) => ({
          not: async (_column, _op, listLiteral) => {
            const excluded = new Set(
              listLiteral
                .replace(/^\(|\)$/g, "")
                .split(",")
                .filter(Boolean),
            );
            for (const row of store.values()) {
              if (row[column] === value && !excluded.has(row.id)) Object.assign(row, patch);
            }
            return { error: null };
          },
        }),
        in: async (_column, ids) => {
          for (const id of ids) {
            const row = store.get(id);
            if (row) Object.assign(row, patch);
          }
          return { error: null };
        },
      }),
      delete: () => ({ or: async () => ({ error: null }) }),
    };
    const cleanupTables = [];
    const clientFactory = () => ({
      from: (table) => ({
        ...fakeTable,
        delete: () => {
          cleanupTables.push(table);
          return { or: async () => ({ error: null }) };
        },
      }),
    });

    await Effect.runPromise(
      syncAiNews({
        backfill: true,
        clientFactory: () => abortableFake(clientFactory()),
        env: {
          SUPABASE_SERVICE_ROLE_KEY: "test",
          SUPABASE_URL: "https://example.supabase.co",
        },
        fetchImpl,
        stateStore: availableStateStore(),
      }),
    );

    assert.equal(store.get("stale-y").selected, false, "掉出精选 feed 的旧条目必须复位");
    assert.equal(store.get("keep-x").selected, true);
    assert.equal(store.get("fresh-z").selected, true);
    assert.deepEqual(cleanupTables, ["ai_news_items"], "同步不得按年龄直接删除公开历史");
  });

  it("never lets the public table read as having no selected item during a sync", async () => {
    // selected feed 未变（304）而 all feed 有更新时，all 的 upsert 会碰到当前精选行。
    // 站点与归档任务在同步期间读到的是这里的中间态，所以逐个写操作后取样。
    const probe = createSelectedFlagProbe([{ id: "keep-x", selected: true }]);
    const fetchImpl = async (url) => {
      if (new URL(url).searchParams.get("mode") === "selected") return new Response(null, { status: 304 });
      const items = [makeUpstreamItem("keep-x")];
      return new Response(
        JSON.stringify({ items, page: { count: items.length, hasMore: false, nextCursor: null } }),
        { status: 200 },
      );
    };

    await Effect.runPromise(
      syncAiNews({
        backfill: true,
        clientFactory: () => probe.client,
        env: { SUPABASE_SERVICE_ROLE_KEY: "test", SUPABASE_URL: "https://example.supabase.co" },
        fetchImpl,
        stateStore: availableStateStore(),
      }),
    );

    assert.deepEqual(probe.selectedIds(), ["keep-x"]);
    const emptied = probe.observed.filter((ids) => ids.length === 0);
    assert.deepEqual(emptied, [], "同步过程中公开表不得出现零精选的可读中间态");
  });

  it("resets only the entries that dropped out of the selected feed", async () => {
    const probe = createSelectedFlagProbe([
      { id: "keep-x", selected: true },
      { id: "stale-y", selected: true },
    ]);
    const fetchImpl = async () => {
      const items = [makeUpstreamItem("keep-x")];
      return new Response(
        JSON.stringify({ items, page: { count: items.length, hasMore: false, nextCursor: null } }),
        { status: 200 },
      );
    };

    await Effect.runPromise(
      syncAiNews({
        backfill: true,
        clientFactory: () => probe.client,
        env: { SUPABASE_SERVICE_ROLE_KEY: "test", SUPABASE_URL: "https://example.supabase.co" },
        fetchImpl,
        stateStore: availableStateStore(),
      }),
    );

    assert.deepEqual(probe.selectedIds(), ["keep-x"]);
    // 只复位掉出精选的条目：不存在"先清全表再点亮"的第二段写入，也不拼 not.in 列表。
    assert.deepEqual(probe.flagWrites, [{ op: "in", ids: ["stale-y"] }]);
  });

  it("keeps the current selection when the selected flag write fails", async () => {
    const probe = createSelectedFlagProbe(
      [
        { id: "keep-x", selected: true },
        { id: "stale-y", selected: true },
      ],
      { failFlagWrite: true },
    );
    const fetchImpl = async () => {
      const items = [makeUpstreamItem("keep-x")];
      return new Response(
        JSON.stringify({ items, page: { count: items.length, hasMore: false, nextCursor: null } }),
        { status: 200 },
      );
    };

    const exit = await Effect.runPromiseExit(
      syncAiNews({
        backfill: true,
        clientFactory: () => probe.client,
        env: { SUPABASE_SERVICE_ROLE_KEY: "test", SUPABASE_URL: "https://example.supabase.co" },
        fetchImpl,
        stateStore: availableStateStore(),
      }),
    );

    assert.equal(exit._tag, "Failure");
    assert.deepEqual(probe.selectedIds(), ["keep-x", "stale-y"], "复位失败只留下过期的精选，不得让仍应精选的条目失去标记");
  });

  it("skips before fetching when another sync holds the shared lease", async () => {
    let fetched = false;
    const stats = await Effect.runPromise(
      syncAiNews({
        clientFactory: () => ({}),
        env: {
          SUPABASE_SERVICE_ROLE_KEY: "test",
          SUPABASE_URL: "https://example.supabase.co",
        },
        fetchImpl: async () => {
          fetched = true;
          throw new Error("should not fetch");
        },
        stateStore: {
          acquire: () => Effect.succeed({ acquired: false, etags: {} }),
        },
      }),
    );

    assert.equal(fetched, false);
    assert.equal(stats.skipped, true);
  });
});

it("interruption aborts the fetch and releases the acquired synchronization lease", async () => {
  const controller = new AbortController();
  let abortedSignal;
  let failures = 0;
  const client = { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }) };
  await Effect.runPromiseExit(
    syncAiNews({
      env: { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "fixture" },
      clientFactory: () => abortableFake(client),
      stateStore: {
        acquire: () => Effect.succeed({ acquired: true, etags: {}, token: {} }),
    assertOwned: () => Effect.void,
        fail: () =>
          Effect.sync(() => {
            failures += 1;
          }),
        succeed: () => Effect.die("interrupted sync must not succeed"),
      },
      fetchImpl: (_url, { signal }) => {
        abortedSignal = signal;
        queueMicrotask(() => controller.abort());
        return new Promise(() => {});
      },
    }),
    { signal: controller.signal },
  );
  assert.equal(abortedSignal.aborted, true);
  assert.equal(failures, 1);
});

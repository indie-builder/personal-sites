import { Cause, Effect } from "effect";
import { TestConsole } from "effect/testing";
import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyUrl,
  expandUrl,
  fetchArticleText,
  fetchGithubRepo,
  isPrivateIp,
  parsePublicHttpUrl,
} from "../modules/x-sync/link-content.mjs";

const throwing = (error) => async () => {
  throw error;
};
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
const networkTimeout = Object.assign(new Error("Connection timed out"), { code: "ETIMEDOUT" });
const ghError = (stderr, extra = {}) => Object.assign(new Error(stderr), { code: 1, stderr, ...extra });

test("expandUrl propagates a network failure instead of swallowing it as null", async () => {
  const exit = await Effect.runPromise(
    Effect.exit(expandUrl("https://t.co/example", { fetchImpl: throwing(networkTimeout), lookup: publicDns })),
  );
  assert.equal(exit._tag, "Failure");
  assert.equal(Cause.hasFails(exit.cause), true);
});

test("fetchArticleText propagates a network failure instead of swallowing it as null", async () => {
  const exit = await Effect.runPromise(
    Effect.exit(fetchArticleText("https://example.com/post", { fetchImpl: throwing(networkTimeout), lookup: publicDns })),
  );
  assert.equal(exit._tag, "Failure");
  assert.equal(Cause.hasFails(exit.cause), true);
});

test("parsePublicHttpUrl and isPrivateIp block non-http schemes and private/loopback addresses", () => {
  assert.ok(parsePublicHttpUrl("https://example.com/path"));
  assert.ok(parsePublicHttpUrl("http://93.184.216.34/"));
  for (const blocked of [
    "file:///etc/passwd",
    "ftp://example.com/file",
    "javascript:alert(1)",
    "http://localhost/admin",
    "http://sub.localhost/",
    "http://printer.local/",
    "http://127.0.0.1:8080/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://172.31.255.254/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://0.0.0.0/",
    "http://[::1]/",
    "http://[fc00::1]/",
    "http://[fd12::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "https://user:pass@example.com/",
  ]) {
    assert.equal(parsePublicHttpUrl(blocked), null, `expected blocked URL: ${blocked}`);
  }
  assert.equal(isPrivateIp("93.184.216.34"), false);
  assert.equal(isPrivateIp("2606:2800:220:1:248:1893:25c8:1946"), false);
  assert.equal(isPrivateIp("::ffff:10.0.0.1"), true);
});

test("expandUrl and fetchArticleText block redirects to loopback/private hosts and private DNS answers", async () => {
  let called = 0;
  const blockedInitial = await Effect.runPromise(
    expandUrl("http://127.0.0.1:8080/secret", {
      fetchImpl: async () => {
        called += 1;
        return new Response(null, { status: 200 });
      },
      lookup: publicDns,
    }),
  );
  assert.equal(blockedInitial, null);
  assert.equal(called, 0);

  const blockedRedirect = await Effect.runPromise(
    expandUrl("https://t.co/hop", {
      fetchImpl: async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }),
      lookup: publicDns,
    }),
  );
  assert.equal(blockedRedirect, null);

  const blockedDns = await Effect.runPromise(
    fetchArticleText("https://rebind.example/post", {
      fetchImpl: async () => {
        called += 1;
        return new Response("secret", { status: 200 });
      },
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    }),
  );
  assert.equal(blockedDns, "");
  assert.equal(called, 0);
});

test("expandUrl follows safe public redirects and returns the final URL", async () => {
  const seen = [];
  const expanded = await Effect.runPromise(
    expandUrl("https://t.co/abc", {
      fetchImpl: async (url) => {
        seen.push(url);
        if (url === "https://t.co/abc") {
          return new Response(null, { status: 301, headers: { location: "https://example.com/article" } });
        }
        return new Response(null, { status: 200 });
      },
      lookup: publicDns,
    }),
  );
  assert.equal(expanded, "https://example.com/article");
  assert.deepEqual(seen, ["https://t.co/abc", "https://example.com/article"]);
});

test("fetchGithubRepo rejects non-github hosts and path traversal without spawning gh", async () => {
  let spawned = 0;
  const forbiddenExec = async () => {
    spawned += 1;
    throw new Error("should not invoke gh");
  };
  for (const invalid of [
    "https://evil.example/github.com/owner/repo",
    "https://evil.example/github.com/../user",
    "https://github.com/../user",
    "https://github.com/%2e%2e/user",
    "https://github.com/owner/..git",
    "https://github.com/owner/...git",
    "ftp://github.com/owner/repo",
  ]) {
    const result = await Effect.runPromise(fetchGithubRepo(invalid, { exec: forbiddenExec }));
    assert.equal(result, null, `expected rejected GitHub URL: ${invalid}`);
  }
  assert.equal(spawned, 0);
  assert.equal(classifyUrl("https://evil.example/github.com/owner/repo"), "article");
});

test("fetchGithubRepo returns null when the repository genuinely 404s", async () => {
  const exit = await Effect.runPromise(
    Effect.exit(fetchGithubRepo("https://github.com/example/missing", { exec: throwing(ghError("gh: Not Found (HTTP 404)")) })),
  );
  assert.equal(exit._tag, "Success");
  assert.equal(exit.value, null);
});

test("fetchGithubRepo logs what it suppresses", async () => {
  const lines = await Effect.runPromise(
    fetchGithubRepo("https://github.com/example/missing", { exec: throwing(ghError("gh: Not Found (HTTP 404)")) }).pipe(
      Effect.flatMap(() => TestConsole.logLines),
      Effect.provide(TestConsole.layer),
    ),
  );
  assert.match(lines.join("\n"), /example\/missing/u);
});

test("fetchGithubRepo propagates authentication failure", async () => {
  const exit = await Effect.runPromise(
    Effect.exit(fetchGithubRepo("https://github.com/example/repo", { exec: throwing(ghError("gh: Bad credentials (HTTP 401)")) })),
  );
  assert.equal(exit._tag, "Failure");
  assert.equal(Cause.hasFails(exit.cause), true);
});

test("fetchGithubRepo propagates a missing gh binary but swallows a missing file", async () => {
  const missingBinary = Object.assign(new Error('Executable not found in $PATH: "gh"'), {
    code: "ENOENT",
    syscall: "spawn gh",
  });
  const spawnExit = await Effect.runPromise(
    Effect.exit(fetchGithubRepo("https://github.com/example/repo", { exec: throwing(missingBinary) })),
  );
  assert.equal(spawnExit._tag, "Failure");
  const missingFile = Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT", syscall: "open" });
  const fileExit = await Effect.runPromise(
    Effect.exit(fetchGithubRepo("https://github.com/example/repo", { exec: throwing(missingFile) })),
  );
  assert.equal(fileExit._tag, "Success");
  assert.equal(fileExit.value, null);
});

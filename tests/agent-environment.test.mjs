import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const trackedDocs = tracked.filter((file) => file.endsWith(".md") && existsSync(path.join(root, file)));
const text = (file) => readFileSync(path.join(root, file), "utf8");
const nonSourcePaths = new Set([
  "apps/web/data/",
  "apps/web/assets/bundle/",
  "apps/miniprogram/.turbo/simulator-smoke.jpg",
  "tools/smaug/.state/",
  "tools/smaug/smaug.config.json",
  "tools/smaug/bookmarks.md",
]);

test("root AGENTS.md stays concise and free of Turborepo auto-injected boilerplate", () => {
  const content = text("AGENTS.md");
  const bytes = Buffer.byteLength(content, "utf8");
  assert.ok(bytes <= 4096, `AGENTS.md is ${bytes} bytes; keep root instructions <= 4096 bytes and encode enforceable rules in lints/tests`);
  assert.doesNotMatch(content, /BEGIN:turborepo-agent-rules/u, "turbo.json sets agentGuidance=false; do not re-add generated Turborepo boilerplate");
});

test("when project skills exist, .claude/skills points to .agents/skills without duplicate tracked skill copies", () => {
  const names = tracked.filter((file) => /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(file)).map((file) => file.split("/")[2]);
  if (names.length === 0) return;
  const entry = path.join(root, ".claude/skills");
  assert.ok(lstatSync(entry).isSymbolicLink(), ".claude/skills must be a directory symlink");
  assert.equal(readlinkSync(entry), "../.agents/skills");
  assert.equal(realpathSync(entry), realpathSync(path.join(root, ".agents/skills")));
  for (const name of names) assert.ok(existsSync(path.join(entry, name, "SKILL.md")), `Unreachable through the directory link: ${name}`);
  assert.ok(tracked.includes(".claude/skills"), "The directory symlink must be tracked");
  assert.deepEqual(tracked.filter((file) => file.startsWith(".claude/skills/")), [], "Skill content must only be tracked in the canonical directory");
});

test("tracked markdown documents resolve their explicit local links", () => {
  for (const file of trackedDocs) {
    const content = text(file);
    for (const [, target] of content.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^[a-z]+:|^#/i.test(target)) continue;
      const resolved = path.resolve(root, path.dirname(file), target.split("#")[0]);
      assert.ok(existsSync(resolved), `${file}: ${target}`);
    }
  }
});

test("root navigation documents reference existing source paths and root bun scripts", () => {
  const { scripts } = JSON.parse(text("package.json"));
  const builtins = new Set(["run", "install", "x", "update", "outdated", "audit", "add", "remove", "publish"]);
  const navDocs = ["README.md", "README.zh-CN.md", "AGENTS.md", "docs/sensitive-data.md", "docs/data-sync.md", "docs/tech-stack-maintenance.md"]
    .filter((f) => existsSync(path.join(root, f)));
  for (const file of navDocs) {
    const content = text(file);
    for (const [, target] of content.matchAll(/`((?:apps|tools|packages|scripts|docs|tests)\/[\w./-]+)`/g)) {
      if (nonSourcePaths.has(target)) continue;
      const prefix = `${target.replace(/\/$/, "")}/`;
      assert.ok(tracked.some((source) => source === target || source.startsWith(prefix)), `${file}: ${target}`);
    }
    for (const [, command] of content.matchAll(/(?:`|^)(?:PLAYWRIGHT_REUSE_BUILD=1 )?bun (?:run )?([a-z][\w:-]*)/gm)) {
      assert.ok(command in scripts || builtins.has(command), `${file}: bun ${command}`);
    }
  }
});

test("the workspace is pinned to Bun and carries no pnpm artifacts", () => {
  assert.ok(existsSync(path.join(root, "bun.lock")), "bun.lock must be committed");
  assert.ok(!existsSync(path.join(root, "pnpm-workspace.yaml")), "pnpm-workspace.yaml must stay removed");
  assert.ok(!existsSync(path.join(root, "pnpm-lock.yaml")), "pnpm-lock.yaml must stay removed");
  assert.equal(JSON.parse(text("package.json")).packageManager, "bun@1.4.5");
});

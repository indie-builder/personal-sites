import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const oxlint = path.join(root, "node_modules/.bin/oxlint");

function walkFiles(dir, matcher) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full, matcher));
    else if (matcher(full)) results.push(full);
  }
  return results;
}

test("site-arch oxlint rules reject planted boundary violations and accept valid code", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "site-arch-lint-"));
  try {
    const config = path.join(dir, "config.json");
    await writeFile(config, JSON.stringify({
      jsPlugins: [{ name: "site-arch", specifier: path.join(root, "scripts/site-arch-lint-plugin.mjs") }],
      rules: {
        "site-arch/no-client-server-import": "error",
        "site-arch/no-exposed-secret-env": ["error", "client"],
        "site-arch/no-sensitive-runtime-path": "error",
        "site-arch/no-dark-mode-class": "error",
        "site-arch/no-sqlite-multi-arg-max": "error",
        "site-arch/no-unconditional-smooth-scroll": "error",
      },
    }));

    const cases = [
      ["route-server-import.tsx", 'import { readDb } from "@/lib/public-database"; export const x = readDb;', false, /no-client-server-import/],
      ["route-sqlite-import.tsx", 'import Database from "better-sqlite3"; export const x = Database;', false, /no-client-server-import/],
      ["route-type-import.tsx", 'import type { CurationItem } from "@/lib/curation-types"; export type X = CurationItem;', true, null],
      ["vite-secret.ts", 'export const key = import.meta.env.VITE_SUPABASE_SERVICE_ROLE_KEY;', false, /no-exposed-secret-env/],
      ["client-service-role.tsx", 'export const key = process.env.SUPABASE_SERVICE_ROLE_KEY;', false, /no-exposed-secret-env/],
      ["sensitive-path.ts", 'export const p = "data/sensitive/x-curation/raw.json";', false, /no-sensitive-runtime-path/],
      ["public-path.ts", 'export const p = "data/curation.sqlite";', true, null],
      ["dark-class.tsx", 'export const cls = "bg-white dark:bg-black";', false, /no-dark-mode-class/],
      ["light-class.tsx", 'export const cls = "bg-background text-foreground";', true, null],
      ["sqlite-multi-max.ts", 'export const sql = "SELECT MAX(MAX(collected_at), MAX(published_at)) FROM curation_items";', false, /no-sqlite-multi-arg-max/],
      ["sqlite-safe-max.ts", 'export const sql = "SELECT MAX(collected_at) AS c, MAX(published_at) AS p FROM curation_items";', true, null],
      ["hardcoded-smooth.tsx", 'export const go = () => window.scrollTo({ top: 0, behavior: "smooth" });', false, /no-unconditional-smooth-scroll/],
      ["reduced-motion-scroll.tsx", 'export const go = (reduced: boolean) => window.scrollTo({ top: 0, behavior: reduced ? "instant" : "smooth" });', true, null],
    ];

    for (const [name, source, valid, pattern] of cases) {
      const target = path.join(dir, name);
      await writeFile(target, source);
      let passed = true;
      let output = "";
      try {
        output = execFileSync(oxlint, ["--config", config, "--no-ignore", target], {
          cwd: dir,
          encoding: "utf8",
          stdio: "pipe",
        });
      } catch (error) {
        passed = false;
        output = `${error.stdout ?? ""}${error.stderr ?? ""}`;
        if (pattern) assert.match(output, pattern, output);
      }
      assert.equal(passed, valid, `${name}: ${source}\n${output}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("shared packages stay isolated from apps and offline content tools", () => {
  const effectPkg = JSON.parse(readFileSync(path.join(root, "packages/effect/package.json"), "utf8"));
  assert.deepEqual(Object.keys(effectPkg.dependencies ?? {}), ["effect"], "@site/effect must depend only on effect");

  const publicDataPkg = JSON.parse(readFileSync(path.join(root, "packages/public-data/package.json"), "utf8"));
  const publicDeps = new Set([
    ...Object.keys(publicDataPkg.dependencies ?? {}),
    ...Object.keys(publicDataPkg.devDependencies ?? {}),
  ]);
  for (const forbidden of [
    "@site/web",
    "@site/content",
    "@earendil-works/pi-coding-agent",
    "@huggingface/transformers",
    "sqlite-vec",
    "@steipete/bird",
  ]) {
    assert.ok(!publicDeps.has(forbidden), `@site/public-data must not depend on ${forbidden}`);
  }

  for (const base of ["apps/web/src", "apps/web/components", "apps/web/lib", "packages/effect/src", "packages/public-data/src"]) {
    const dir = path.join(root, base);
    if (!existsSync(dir)) continue;
    for (const file of walkFiles(dir, (f) => /\.[cm]?[jt]sx?$/.test(f))) {
      const content = readFileSync(file, "utf8");
      assert.doesNotMatch(content, /from\s+["'][^"']*tools\/content|from\s+["']@site\/content["']/u, `${path.relative(root, file)} must not import tools/content`);
    }
  }
});

test("public web page routes declare CDN pageCacheControl headers", () => {
  const routesDir = path.join(root, "apps/web/src/routes");
  const excluded = new Set(["__root.tsx", "opengraph-image.tsx"]);
  const pageRoutes = walkFiles(routesDir, (f) => f.endsWith(".tsx") && !excluded.has(path.basename(f)));
  assert.ok(pageRoutes.length >= 10, `expected >= 10 public page routes, found ${pageRoutes.length}`);
  for (const file of pageRoutes) {
    const content = readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    assert.match(content, /pageCacheControl\(/u, `${rel} must declare CDN caching via pageCacheControl(...)`);
    assert.match(content, /headers\s*:/u, `${rel} must export route headers`);
  }
});

test("web stylesheets stay light-only with no dark color-scheme overrides", () => {
  for (const base of ["apps/web/src", "apps/web/components"]) {
    const dir = path.join(root, base);
    for (const file of walkFiles(dir, (f) => f.endsWith(".css"))) {
      const content = readFileSync(file, "utf8");
      assert.doesNotMatch(content, /prefers-color-scheme\s*:\s*dark/u, `${path.relative(root, file)} must not add dark color-scheme overrides`);
    }
  }
});

test("web tests that stub globals always restore them with unstubAllGlobals", () => {
  const dir = path.join(root, "apps/web/tests");
  for (const file of walkFiles(dir, (f) => /\.test\.tsx?$/.test(f))) {
    const content = readFileSync(file, "utf8");
    if (content.includes("vi.stubGlobal(")) {
      assert.match(content, /vi\.unstubAllGlobals\(/u, `${path.relative(root, file)} calls vi.stubGlobal without vi.unstubAllGlobals cleanup`);
    }
  }
});

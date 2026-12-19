# Project Instructions

- Prefer the simplest implementation that meets the current need; reuse existing code before adding abstractions or dependencies.
- No backward-compatibility layers unless requested; replace old APIs and structures directly and update callers.
- Web (`apps/web`, TanStack Start on Vite + Nitro) is the primary product across desktop and mobile (320/390px + landscape). Native clients (`apps/android/`, `apps/ios/`, `apps/miniprogram/`) consume public GET APIs and `POST /api/ask`; follow each client's README for platform checks.

## Irreducible Rules (not enforced by CI/lint)

- **Visual direction**: Preserve the desktop-first sticky identity rail + continuous flat monochrome content-flow layout. No card grids, glass/blur, heavy shadows, or accent colors outside the opening loader. Interactive controls need >=44px touch targets, visible keyboard focus, listener cleanup, and `prefers-reduced-motion` handling.
- **Effect**: Return Effects from business functions (`apps/web/src/lib`, `packages/public-data/src`, `tools/content/modules`) using `@site/effect` (`io`/`attempt`) and Effect `Schema`; execute at server-function, route-handler, React-callback, or CLI boundaries, propagating `AbortSignal`.
- **Commands**: Use Bun (`bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`). File-scoped: `bunx oxlint <file>`, `cd apps/web && bunx vitest run <test>`. For browser regressions: `bun run test:e2e` and `bun run test:e2e:touch` (port 7100; reuse running dev server on port 3000 via `bun run dev:domain`).
- **Data safety**: Public content comes only from `data/curation.sqlite`, `data/ai-news.sqlite`, and Supabase `ai_news_public_items` (see `docs/sensitive-data.md`). Treat `curation:*`, `douyin:*`, `github:starred:*`, `ai-news:*`, and `supabase:push` as real data operations, never validation commands; run `bun run supabase:push -- --dry-run` before DB writes.
- **Git & commits**: Keep `tools/smaug` out of outer-repo commits. Run `bun run git:safety` before commits touching content or config. Use Chinese Conventional Commit subjects. Merging, force-pushing, or pushing directly to the default branch requires explicit user approval.

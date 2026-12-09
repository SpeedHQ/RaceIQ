### Features
- On Session Analyse and the Pit Crew dashboard, see per-stint fuel use and average tire wear, kept across sessions and restarts and used to estimate pit stops.
- On the new Race strategy page, generate, duplicate and save fuel and tire plans for timed or lap-count races from your recorded stints, with a safety margin and stops that keep the same tires, in games that report the fitted tire compound.
- AC Evo Car images

### Fixes
- Recording and importing Assetto Corsa EVO sessions no longer slows down when the game reports no track name, such as in solo or time-attack sessions.
- Track pages and Compare no longer fail to load corner sections for tracks with a very short or broken recorded outline.

### Internal
- Split race-strategy server, planner, and dashboard code into smaller units so the Fallow complexity and dead-code audit passes.
- Recording E2E suites run game packages in parallel. Local browser E2E gives each worker its own seeded server, boots all servers concurrently, reuses the seeded snapshot until seed inputs change (run output no longer counts as a seed input), skips the production build when its inputs are unchanged, and skips traces unless `PW_TRACE` is set; E2E servers no longer poll for running games. CI sizes seeded browser shards from measured project times, can set Playwright workers per shard, and the slowest browser tests share imports, batch cleanup and drop redundant reloads and waits.
- Workspaces declare the dependencies they import, lint through one shared `oxlint` install, and carry boundary tags that `bun run lint` now enforces with `turbo boundaries`; cross-package imports go through package exports. Every workspace lives under `apps/` (client, backend, desktop, e2e) or `packages/` (including `backend-core`, `shared`, and `tooling`). Game packages build against new `game-sdk` and `game-kunos` packages with host-injected ports instead of the backend core, and shared test and browser-test helpers live in `test-support` and `e2e-support`, with test preloads declared per package. Shared test data lives in `test-fixtures`; the database, runtime configuration and experiment analysis are split out of `backend-core` into `db`, `runtime-config` and `experiments`; Setups, Settings and the AI assistant UI are feature packages.
- The desktop shell stops the backend gracefully on Windows through a stdin shutdown command, and the native source supervisor stops injected sources under E2E so LMU dumps finalize.

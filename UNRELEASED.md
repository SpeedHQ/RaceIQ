### Features
- AC Evo Car images
- The track Laps page now shows how your pace, sectors and consistency change from session to session, groups laps by session, and shows and filters by tyre compound when the game reports it. Session lap tables also show the tyre compound, including for laps recorded before this update.
### Fixes
- Recording and importing Assetto Corsa EVO sessions no longer slows down when the game reports no track name, such as in solo or time-attack sessions.
- Track pages and Compare no longer fail to load corner sections for tracks with a very short or broken recorded outline.
- Exported iRacing laps now import with their lap and correct lap time, instead of 0 laps or the previous lap's time.
- iRacing laps now show the same three sectors as other games, with a Laps tab switch to view the track's own iRacing splits; reprocess existing iRacing sessions to update them.

### Internal
- Recording E2E suites run game packages in parallel. Local browser E2E gives each worker its own seeded server, boots all servers concurrently, reuses the seeded snapshot until seed inputs change (run output no longer counts as a seed input), skips the production build when its inputs are unchanged, and skips traces unless `PW_TRACE` is set; E2E servers no longer poll for running games. CI sizes seeded browser shards from measured project times, can set Playwright workers per shard, and the slowest browser tests share imports, batch cleanup and drop redundant reloads and waits.
- Workspaces declare the dependencies they import, lint through one shared `oxlint` install, and carry boundary tags that `bun run lint` now enforces with `turbo boundaries`; cross-package imports go through package exports. Every workspace lives under `apps/` (client, backend, desktop, e2e) or `packages/` (including `backend-core`, `shared`, and `tooling`). Game packages build against new `game-sdk` and `game-kunos` packages with host-injected ports instead of the backend core, and shared test and browser-test helpers live in `test-support` and `e2e-support`, with test preloads declared per package. Shared test data lives in `test-fixtures`; the database, runtime configuration and experiment analysis are split out of `backend-core` into `db`, `runtime-config` and `experiments`; Setups, Settings and the AI assistant UI are feature packages.
- The desktop shell stops the backend gracefully on Windows through a stdin shutdown command, and the native source supervisor stops injected sources under E2E so LMU dumps finalize.
- Moved user guides to top-level `user-docs/` so the website can publish them, rewrote them as short task-based pages with a Troubleshooting section and a Getting started page and a Stream overlays in OBS guide, and moved implementation detail to `docs/`.

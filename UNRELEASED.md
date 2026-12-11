### Features
- AC Evo Car images
- The track Laps page now shows how your pace, sectors and consistency change from session to session, groups laps by session, scrolls through long lap lists with the filters and column headers kept in view, shows consistency over your last 100 laps with a change since your first session, lets you jump to the laps behind your theoretical best, keeps its layout when no laps match, and shows and filters by car class and tyre compound when the game reports them. Session lap tables also show the tyre compound, including for laps recorded before this update.
- In Replay and Compare’s Spectate view, show installed Assetto Corsa EVO and F1 2025 scenery in an optional black wireframe style that highlights kerbs and leaves out trees.
- OBS stream overlays have a sharper broadcast look and add lap times, a pace chart, steering inputs, sectors, tyres, fuel, ERS, track map, g-force, weather and a post-session recap.
- Car damage on the F1 live dashboard and the OBS damage overlay now shows a labelled top-down car, with damaged parts highlighted by severity.
### Fixes
- On the Sessions page, Replay works again for laps from recent recordings instead of showing "Raw telemetry removed".
- Recording and importing Assetto Corsa EVO sessions no longer slows down when the game reports no track name, such as in solo or time-attack sessions.
- Track pages and Compare no longer fail to load corner sections for tracks with a very short or broken recorded outline.
- Exported iRacing laps now import with their lap and correct lap time, instead of 0 laps or the previous lap's time.
- iRacing laps now show the same three sectors as other games, with a Laps tab switch to view the track's own iRacing splits; reprocess existing iRacing sessions to update them.
- New Le Mans Ultimate recordings that keep opponent data load and process faster. Older RaceIQ versions cannot read opponent data from these recordings.

### Internal

- Development startup and translation edits no longer wait on full Paraglide type generation; messages are ready in about a second and declarations follow in the background.
- Recording E2E suites run game packages in parallel. Local browser E2E gives each worker its own seeded server, boots all servers concurrently, reuses the seeded snapshot until seed inputs change (run output no longer counts as a seed input), skips the production build when its inputs are unchanged, and skips traces unless `PW_TRACE` is set; E2E servers no longer poll for running games. CI sizes seeded browser shards from measured project times, can set Playwright workers per shard, and the slowest browser tests share imports, batch cleanup and drop redundant reloads and waits.
- Workspaces declare the dependencies they import, lint through one shared `oxlint` install, and carry boundary tags that `bun run lint` now enforces with `turbo boundaries`; cross-package imports go through package exports. Every workspace lives under `apps/` (client, backend, desktop, e2e) or `packages/` (including `backend-core`, `shared`, and `tooling`). Game packages build against new `game-sdk` and `game-kunos` packages with host-injected ports instead of the backend core, and shared test and browser-test helpers live in `test-support` and `e2e-support`, with test preloads declared per package. Shared test data lives in `test-fixtures`; the database, runtime configuration and experiment analysis are split out of `backend-core` into `db`, `runtime-config` and `experiments`; Setups, Settings and the AI assistant UI are feature packages.
- The desktop shell stops the backend gracefully on Windows through a stdin shutdown command, and the native source supervisor stops injected sources under E2E so LMU dumps finalize.
- Moved user guides to top-level `user-docs/` so the website can publish them, rewrote them as short task-based pages with a Troubleshooting section and a Getting started page and a Stream overlays in OBS guide, and moved implementation detail to `docs/`.
- `bun run db:seed` takes under half as long: LMU capture verification, session processing and opponent indexing run alongside each other, LMU frame checks use a fast hash, and LMU recording parses a stable session context once instead of per frame. A default seed into a fresh `DATA_DIR` is cached locally and later runs restore it; `--no-cache` forces an import.

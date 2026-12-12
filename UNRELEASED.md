### Features
- AC Evo Car images
- Assetto Corsa EVO adds Eifel Free Roam and records Time Attack runs and sprint races: the Tracks page has a searchable Free Roam road map and Circuits, Time Attack and Sprints tabs, each run gets its own Sessions row, Runs page and checkpoint replay with the game's Eifel scenery, and runs with a car reset don't count as your best. Newer cars and more track layouts are also recognised.
- The track Laps page now shows how your pace, sectors and consistency change from session to session, groups laps by session, scrolls through long lap lists with the filters and column headers kept in view, shows consistency over your last 100 laps with a change since your first session, lets you jump to the laps behind your theoretical best, keeps its layout when no laps match, and shows and filters by car class and tyre compound when the game reports them. Session lap tables also show the tyre compound, including for laps recorded before this update.
- In Replay and Compare’s Spectate view, show installed Assetto Corsa EVO and F1 2025 scenery in an optional black wireframe style that highlights kerbs and leaves out trees.
- Track maps and Replay now show a racing line on every Forza Motorsport, F1 25 and Automobilista 2 track and on Assetto Corsa EVO Time Attack and sprint routes, where the game doesn't provide one; the Tracks page map and Replay can switch to the generated racing line on tracks where the game provides its own, and the AI coach can measure your lap against it.
- Replay insights for Assetto Corsa Competizione, Assetto Corsa EVO and Forza Motorsport now flag laps where the car left the track, naming the corner and how long you were off.
- Replay for Assetto Corsa Competizione, Assetto Corsa EVO, Forza Motorsport, F1 25, Automobilista 2 and Le Mans Ultimate can show a personal racing line built from your own laps in that car, with marked brake and full-throttle points, a callout on the next one showing the target speeds and the time you lose there, and a target speed trace, plus a corner-by-corner comparison and a car profile showing the grip, braking and acceleration limits the line was built from.
- In Lap Replay and Compare, corner names in AI analysis and chat are clickable: the replay jumps to that corner, marks it on the map and telemetry chart, and plays it once (Shift-click to loop, Esc to stop).
- OBS stream overlays have a sharper broadcast look and add lap times, a pace chart, steering inputs, sectors, tyres, fuel, ERS, track map, g-force, weather and a post-session recap.
- Car damage on the F1 live dashboard and the OBS damage overlay now shows a labelled top-down car, with damaged parts highlighted by severity.
### Fixes
- F1 25 gaps to the car ahead and to the leader now use the game's own timing instead of an estimate from distance and speed.
- Live iRacing telemetry now shows channels such as suspension travel while you drive, instead of reporting them as unavailable.
- On the Sessions page, show a hand cursor over desktop rows that can expand.
- On the Sessions page, Replay works again for laps from recent recordings instead of showing "Raw telemetry removed".
- Recording and importing Assetto Corsa EVO sessions no longer slows down when the game reports no track name, such as in solo or time-attack sessions.
- Track pages and Compare no longer fail to load corner sections for tracks with a very short or broken recorded outline.
- Exported iRacing laps now import with their lap and correct lap time, instead of 0 laps or the previous lap's time.
- iRacing laps now show the same three sectors as other games, with a Laps tab switch to view the track's own iRacing splits; reprocess existing iRacing sessions to update them.
- New Le Mans Ultimate recordings that keep opponent data load and process faster. Older RaceIQ versions cannot read opponent data from these recordings.
- F1 25 braking and acceleration g-force now come from the right sensor axis instead of the car's vertical load.

### Internal
<<<<<<< HEAD
- Dump mode writes `.riqdump` files that also hold the game's raw output 1:1 (full shared-memory pages for ACC, AC Evo and LMU, raw SDK bytes for iRacing), so fields a game adds later can be extracted from old dumps. Raw capture is dump-only; production processing is unchanged, and legacy `.bin` dumps still replay. New recording fixtures must be `.riqdump` captures: `bun run fixtures:create` rejects legacy dumps, and existing `.bin` fixtures stay only for the tests that already use them.
- Development startup and translation edits no longer wait on full Paraglide type generation; messages are ready in about a second and declarations follow in the background.
- Recording E2E suites run game packages in parallel. Local browser E2E gives each worker its own seeded server, boots all servers concurrently, reuses the seeded snapshot until seed inputs change (run output no longer counts as a seed input), skips the production build when its inputs are unchanged, and skips traces unless `PW_TRACE` is set; E2E servers no longer poll for running games. CI sizes seeded browser shards from measured project times, can set Playwright workers per shard, and the slowest browser tests share imports, batch cleanup and drop redundant reloads and waits.
- Workspaces declare the dependencies they import, lint through one shared `oxlint` install, and carry boundary tags that `bun run lint` now enforces with `turbo boundaries`; cross-package imports go through package exports. Every workspace lives under `apps/` (client, backend, desktop, e2e) or `packages/` (including `backend-core`, `shared`, and `tooling`). Game packages build against new `game-sdk` and `game-kunos` packages with host-injected ports instead of the backend core, and shared test and browser-test helpers live in `test-support` and `e2e-support`, with test preloads declared per package. Shared test data lives in `test-fixtures`; the database, runtime configuration and experiment analysis are split out of `backend-core` into `db`, `runtime-config` and `experiments`; Setups, Settings and the AI assistant UI are feature packages.
- The desktop shell stops the backend gracefully on Windows through a stdin shutdown command, and the native source supervisor stops injected sources under E2E so LMU dumps finalize.
- UI screenshot captures moved out of the E2E suite into `apps/e2e/ui-screenshots/`, and PR screenshot comparisons now include the racing-line replay panels and generated line on track detail.
- Moved user guides to top-level `user-docs/` so the website can publish them, rewrote them as short task-based pages with a Troubleshooting section and a Getting started page, a Stream overlays in OBS guide and an Experiments guide, and moved implementation detail to `docs/`.
- `bun run db:seed` takes under half as long: LMU capture verification, session processing and opponent indexing run alongside each other, LMU frame checks use a fast hash, and LMU recording parses a stable session context once instead of per frame. A default seed into a fresh `DATA_DIR` is cached locally and later runs restore it; `--no-cache` forces an import.
- Assetto Corsa EVO and F1 25 track scenes share one scene engine (wire contract, venue lifecycle, viewer stream) and decode on a pool of worker threads, so venue indexing and cell requests no longer wait behind decoding and another game's scene needs only its own file readers.
- The CI telemetry catalog check no longer fails when the base branch moves during a pull request run.
- The release upgrade smoke runs against releases from before the workspace move and skips imported .ibt sessions when verifying per-lap captures, and release E2E covers Eifel without an installed game, Space on focused Spectate controls, and the F1 live ERS gauge.
- Pull requests whose lockfile changes only follow their own package manifest edits no longer run every CI browser and render check.
- Diagnostics downloads now include `crash.log` and `launcher.log`, and the server log records every process exit code, main-thread stalls, and slow capture flushes and database writes, so unexpected shutdowns and freezes can be traced.
- Session capture files are now written and flushed on a worker thread so disk flushes can't stall live telemetry.
=======

- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
>>>>>>> origin/main

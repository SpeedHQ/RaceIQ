### Features
- On Session Analyse and the Pit Crew dashboard, see per-stint fuel use and average tire wear, kept across sessions and restarts and used to estimate pit stops.
- On the new Race strategy page, generate, duplicate and save fuel and tire plans with a stint timeline and summary for timed or lap-count races from your recorded stints, with a safety margin and stops that keep the same tires, in games that report the fitted tire compound.
- On the Race strategy page, a Race Strategist chat adjusts your unsaved plan from your measured stints; you review the changes, undo them, and save.
- AC Evo Car images
- Assetto Corsa EVO adds Eifel Free Roam and records Time Attack runs and sprint races: the Tracks page has a searchable Free Roam road map and Circuits, Time Attack and Sprints tabs, each run gets its own Sessions row, Runs page and checkpoint replay with the game's Eifel scenery, and runs with a car reset don't count as your best. Newer cars and more track layouts are also recognised.
- The track Laps page now shows how your pace, sectors and consistency change from session to session, groups laps by session, scrolls through long lap lists with the filters and column headers kept in view, shows consistency over your last 100 laps with a change since your first session, lets you jump to the laps behind your theoretical best, keeps its layout when no laps match, and shows and filters by car class and tyre compound when the game reports them. Session lap tables also show the tyre compound, including for laps recorded before this update.
- In Replay and Compare’s Spectate view, show installed Assetto Corsa EVO and F1 2025 scenery in an optional black wireframe style that highlights kerbs and leaves out trees.
- In Lap Replay and Compare, corner names in AI analysis and chat are clickable: the replay jumps to that corner, marks it on the map and telemetry chart, and plays it once (Shift-click to loop, Esc to stop).
- OBS stream overlays have a sharper broadcast look and add lap times, a pace chart, steering inputs, sectors, tyres, fuel, ERS, track map, g-force, weather and a post-session recap.
- Car damage on the F1 live dashboard and the OBS damage overlay now shows a labelled top-down car, with damaged parts highlighted by severity.
- macOS users can download a signed and notarized RaceIQ desktop app from each release, and install new versions from the app bar's update dialog or the tray's "Check for updates…" item.
- Diagnostics exports now show whether RaceIQ runs in Docker, the desktop app or as a server.
- The macOS desktop app's title bar has Back, Forward, Home and Reload buttons and shows the current page title, also available from the Navigate menu (⌘[, ⌘], ⇧⌘H, ⌘R), so a page without its own navigation no longer strands you.

### Fixes

- Suspension springs in the lap replay now stay attached to the car when it pitches, rolls or flips.
- RaceIQ no longer shuts down mid-session when saving a lap or starting a session on slower disks, which previously required restarting RaceIQ.
- Forza Motorsport and F1 25 track maps now use track limits taken directly from the games.

### Internal
- Split race-strategy server, planner, and dashboard code into smaller units so the Fallow complexity and dead-code audit passes.
- Dump mode writes `.riqdump` files that also hold the game's raw output 1:1 (full shared-memory pages for ACC, AC Evo and LMU, raw SDK bytes for iRacing), so fields a game adds later can be extracted from old dumps. Raw capture is dump-only; production processing is unchanged, and legacy `.bin` dumps still replay. New recording fixtures must be `.riqdump` captures: `bun run fixtures:create` rejects legacy dumps, and existing `.bin` fixtures stay only for the tests that already use them.
- Development startup and translation edits no longer wait on full Paraglide type generation; messages are ready in about a second and declarations follow in the background.
- Recording E2E suites run game packages in parallel. Local browser E2E gives each worker its own seeded server, boots all servers concurrently, reuses the seeded snapshot until seed inputs change (run output no longer counts as a seed input), skips the production build when its inputs are unchanged, and skips traces unless `PW_TRACE` is set; E2E servers no longer poll for running games. CI sizes seeded browser shards from measured project times, can set Playwright workers per shard, and the slowest browser tests share imports, batch cleanup and drop redundant reloads and waits.
- Workspaces declare the dependencies they import, lint through one shared `oxlint` install, and carry boundary tags that `bun run lint` now enforces with `turbo boundaries`; cross-package imports go through package exports. Every workspace lives under `apps/` (client, backend, desktop, e2e) or `packages/` (including `backend-core`, `shared`, and `tooling`). Game packages build against new `game-sdk` and `game-kunos` packages with host-injected ports instead of the backend core, and shared test and browser-test helpers live in `test-support` and `e2e-support`, with test preloads declared per package. Shared test data lives in `test-fixtures`; the database, runtime configuration and experiment analysis are split out of `backend-core` into `db`, `runtime-config` and `experiments`; Setups, Settings and the AI assistant UI are feature packages.
- The desktop shell stops the backend gracefully on Windows through a stdin shutdown command, and the native source supervisor stops injected sources under E2E so LMU dumps finalize.
- Moved user guides to top-level `user-docs/` so the website can publish them, rewrote them as short task-based pages with a Troubleshooting section and a Getting started page, a Stream overlays in OBS guide and an Experiments guide, and moved implementation detail to `docs/`.
- `bun run db:seed` takes under half as long: LMU capture verification, session processing and opponent indexing run alongside each other, LMU frame checks use a fast hash, and LMU recording parses a stable session context once instead of per frame. A default seed into a fresh `DATA_DIR` is cached locally and later runs restore it; `--no-cache` forces an import.
- Assetto Corsa EVO and F1 25 track scenes share one scene engine (wire contract, venue lifecycle, viewer stream) and decode on a pool of worker threads, so venue indexing and cell requests no longer wait behind decoding and another game's scene needs only its own file readers.
- The CI telemetry catalog check no longer fails when the base branch moves during a pull request run.

- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
- Pull requests whose lockfile changes only follow their own package manifest edits no longer run every CI browser and render check.
- Diagnostics downloads now include `crash.log` and `launcher.log`, and the server log records every process exit code, main-thread stalls, and slow capture flushes and database writes, so unexpected shutdowns and freezes can be traced.
- Session capture files are now written and flushed on a worker thread so disk flushes can't stall live telemetry.
- Removed the bundled TUMFTM track data and the Forza track calibration, which are no longer needed now that track maps use game-native track limits.
- Windows updates now replace the bundled app data and native modules instead of leaving files from older versions behind; user data in `%APPDATA%\RaceIQ` is untouched.

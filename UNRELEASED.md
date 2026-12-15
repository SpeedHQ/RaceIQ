### Breaking
- Phone dashboard links moved from `/portable/combo-1` and `/portable/combo-2` to `/overlays/combo-1` and `/overlays/combo-2`; rescan the QR code or update saved bookmarks.

### Features
- AC Evo Car images
- Assetto Corsa EVO adds Eifel Free Roam and records Time Attack runs and sprint races: the Tracks page has a searchable Free Roam road map and Circuits, Time Attack and Sprints tabs, each run gets its own Sessions row, Runs page and checkpoint replay with the game's Eifel scenery, and runs with a car reset don't count as your best. Newer cars and more track layouts are also recognised.
- The track Laps page now shows how your pace, sectors and consistency change from session to session, groups laps by session, scrolls through long lap lists with the filters and column headers kept in view, shows consistency over your last 100 laps with a change since your first session, lets you jump to the laps behind your theoretical best, keeps its layout when no laps match, and shows and filters by car class and tyre compound when the game reports them. Session lap tables also show the tyre compound, including for laps recorded before this update.
- In Replay and Compare’s Spectate view, show installed Assetto Corsa EVO and F1 2025 scenery in an optional black wireframe style that highlights kerbs and leaves out trees.
- In Lap Replay and Compare, corner names in AI analysis and chat are clickable: the replay jumps to that corner, marks it on the map and telemetry chart, and plays it once (Shift-click to loop, Esc to stop).
- OBS stream overlays have a sharper broadcast look and add lap times, a pace chart, steering inputs, sectors, tyres, fuel, ERS, track map, g-force, weather and a post-session recap.
- OBS overlay widget URLs work without signing in, even with a dashboard password; anyone who can reach RaceIQ can view live telemetry, session recaps and track maps through them, but not change anything.
- Car damage on the F1 live dashboard and the OBS damage overlay now shows a labelled top-down car, with damaged parts highlighted by severity.
- Signed RaceIQ desktop apps for macOS (notarized) and Windows ship with each release and install new versions from the app bar's update dialog or the tray's "Check for updates…" item.
- Diagnostics exports now show whether RaceIQ runs in Docker, the desktop app or as a server.
- The macOS desktop app's title bar has Back, Forward, Home and Reload buttons and shows the current page title, also available from the Navigate menu (⌘[, ⌘], ⇧⌘H, ⌘R), so a page without its own navigation no longer strands you.
- The sidebar's Portable button is now Overlays; it switches the sidebar to Home, Dashboards, Streaming and Game overlay pages. New Relative, Delta, Session and Flags widgets join the Streaming page.
- RaceIQ Desktop for Windows can show your overlay widgets on top of your game in borderless or windowed mode, only while the game is in front. A saved layout and Edit layout (or Ctrl+Shift+O) let you add, drag, resize and save widgets directly on screen in one overlay layer, and you can save and load named layout presets per game, with Race and Practice starter layouts; new Brake points, Throttle pickup and Pit estimate widgets show countdowns to your reference lap's braking and throttle points and your laps until the pit stop, with the reference chosen per widget as your last lap, session best or all-time best; widgets show sample data until your game sends telemetry. These controls are not available in a browser or the standalone server.
- Track maps and Replay now show a racing line on every Forza Motorsport, F1 25 and Automobilista 2 track and on Assetto Corsa EVO Time Attack and sprint routes, where the game doesn't provide one; the Tracks page map and Replay can switch to the geometric racing line on tracks where the game provides its own, and the AI coach can measure your lap against it.
- Replay insights for Assetto Corsa Competizione, Assetto Corsa EVO and Forza Motorsport now flag laps where the car left the track, naming the corner and how long you were off.
- Replay for Assetto Corsa Competizione, Assetto Corsa EVO, Forza Motorsport, F1 25, Automobilista 2 and Le Mans Ultimate can show a personal racing line built from your own laps in that car, with marked brake, throttle-on and full-throttle points, callouts on the next ones showing the target speeds and the time you lose there, and a target speed trace, plus a corner-by-corner comparison and a car profile showing the grip, braking and acceleration limits the line was built from, with a cursor tracking the car during playback. The AI coach can also read this line, its corner targets and predicted lap time, and compare your lap against it.
- Your personal racing line is built from your laps on the tune assigned to that car and track when you have at least two, and ignores laps more than 7% slower than your best.
- In Replay, the Corner targets tab of the racing line panel shows the potential time to gain in each corner and in total, and marks each target as high or low confidence.
- On the Session Analyse page, the new Racing line tab for Assetto Corsa Competizione, Assetto Corsa EVO, Forza Motorsport, F1 25, Automobilista 2 and Le Mans Ultimate shows, lap by lap, how your brake points, minimum speed and full-throttle points change against your personal racing line.
- On the Session Analyse page, the new Coaching view compares your selected lap with your personal racing line on a synced track map and speed chart, showing your cumulative time delta and total time left on the table.

- Sessions recorded before a lap detection or race result update are now updated automatically when RaceIQ starts, with progress shown in the corner instead of a prompt to confirm. AI reports for updated laps are kept and marked as out of date instead of being deleted.

### Fixes

- RaceIQ no longer crashes on startup on Windows PCs that can't load the LMU telemetry database reader; only importing LMU `.duckdb` recordings is affected on those PCs.
- Compare, Replay and Spectate no longer freeze RaceIQ for several seconds while lap telemetry loads, so other pages and requests stay responsive.
- F1 25 braking and acceleration g-force now come from the right sensor axis instead of the car's vertical load.
- Suspension springs in the lap replay now stay attached to the car when it pitches, rolls or flips.
- F1 25 gaps to the car ahead and to the leader now use the game's own timing instead of an estimate from distance and speed.
- Live iRacing telemetry now shows channels such as suspension travel while you drive, instead of reporting them as unavailable.
- On the Sessions page, show a hand cursor over desktop rows that can expand.
- On Windows, a fresh RaceIQ install now starts at login as intended; updating keeps the start-at-login choice you made.
- On the Sessions page, Replay works again for laps from recent recordings instead of showing "Raw telemetry removed".
- Recording and importing Assetto Corsa EVO sessions no longer slows down when the game reports no track name, such as in solo or time-attack sessions.
- Track pages and Compare no longer fail to load corner sections for tracks with a very short or broken recorded outline.
- Exported iRacing laps now import with their lap and correct lap time, instead of 0 laps or the previous lap's time.
- iRacing laps now show the same three sectors as other games, with a Laps tab switch to view the track's own iRacing splits; reprocess existing iRacing sessions to update them.
- New Le Mans Ultimate recordings that keep opponent data load and process faster. Older RaceIQ versions cannot read opponent data from these recordings.
- RaceIQ no longer shuts down mid-session when saving a lap or starting a session on slower disks, which previously required restarting RaceIQ.
- Forza Motorsport and F1 25 track maps now use track limits taken directly from the games.
- Track maps and lap replays now show every circuit the right way round in all views, using the game's track map for every track instead of one built from your own laps.
- Le Mans Ultimate laps now record their own lap time instead of the previous lap's, so clean laps are no longer marked invalid, and a session that starts in the garage no longer turns its first flying lap into an out lap.
- Analyse now lets you pick laps to review when a session has no valid laps, instead of showing a dead end.
- Zoomed-out Replay now follows the car smoothly instead of stopping and jumping on games that update lap distance only a few times a second, such as Le Mans Ultimate.
- Imported or reprocessed Assetto Corsa EVO Time Attack recordings now keep each run's route and checkpoint splits, and runs with a car reset are marked invalid as they are when driven live.
- Assetto Corsa Evo laps now start and end where the car crosses the start/finish line, instead of a few metres past it, in Replay and lap analysis.
- Assetto Corsa Competizione lap times now match the time the game reports, instead of up to a few hundredths of a second short.
- Laps imported from a RaceIQ export keep the sector times they were saved with.
- Notes, favourites and tune links on a lap are kept when RaceIQ re-detects the laps of a session.
- Fuel use and tyre wear are no longer lost after RaceIQ re-detects the laps of a session.
- Assetto Corsa EVO time attack replays no longer show the car floating above the track edges when the track scene is off.

### Internal

- Startup logs and crash reports now record the RaceIQ version, OS, CPU model, core count and memory, and LMU DuckDB reader load failures are logged.
- Affected-test selection now follows narrower modules: LMU partition and frame headers, recording fixture frames, fixture paths and database initialization no longer pull unrelated code into test preloads, and backend integration tests no longer initialize every game server adapter globally.
- Affected test runs select fewer packages: settings, sessions and setups no longer depend on the full lap replay package, replay contracts live in a small `@raceiq/lap-replay-contracts` package, and root `package.json` edits rerun only tooling tests.
- Affected test runs now run only the test files whose imports or referenced worker and script paths reach a changed file inside each selected package; `bun run test:affected-replay` compares package-level and file-level selection over recent commits, and `bun run test:affected-canary` checks that skipped tests never load the changed files.
- Workspace dependencies now match real usage: test-fixtures readers declare it, unused workspace dependencies are gone, game-sdk, db and analysis-core no longer depend on AC Evo metadata, and release version bumps no longer rewrite the generated telemetry catalog.
- Telemetry catalog source hashes moved to `telemetry-catalog.provenance.json`, so parser edits that leave catalog content unchanged no longer change the runtime catalog, its content hash, or every test importing it; Raw Telemetry provenance tooltips no longer show the source hash.
- Dump mode writes `.riqdump` files that also hold the game's raw output 1:1 (full shared-memory pages for ACC, AC Evo and LMU, raw SDK bytes for iRacing), so fields a game adds later can be extracted from old dumps. Raw capture is dump-only; production processing is unchanged, and legacy `.bin` dumps still replay. New recording fixtures must be `.riqdump` captures: `bun run fixtures:create` rejects legacy dumps, and existing `.bin` fixtures stay only for the tests that already use them.
- Development startup and translation edits no longer wait on full Paraglide type generation; messages are ready in about a second and declarations follow in the background.
- Only one RaceIQ server can use a data folder at a time; a second one exits with "RaceIQ server is already running".
- Recording E2E suites run game packages in parallel. Local browser E2E gives each worker its own seeded server, boots all servers concurrently, reuses the seeded snapshot until seed inputs change (run output no longer counts as a seed input), skips the production build when its inputs are unchanged, and skips traces unless `PW_TRACE` is set; E2E servers no longer poll for running games. CI sizes seeded browser shards from measured project times, can set Playwright workers per shard, and the slowest browser tests share imports, batch cleanup and drop redundant reloads and waits.
- Workspaces declare the dependencies they import, lint through one shared `oxlint` install, and carry boundary tags that `bun run lint` now enforces with `turbo boundaries`; cross-package imports go through package exports. Every workspace lives under `apps/` (client, backend, desktop, e2e) or `packages/` (including `backend-core`, `shared`, and `tooling`). Game packages build against new `game-sdk` and `game-kunos` packages with host-injected ports instead of the backend core, and shared test and browser-test helpers live in `test-support` and `e2e-support`, with test preloads declared per package. Shared test data lives in `test-fixtures`; the database, runtime configuration and experiment analysis are split out of `backend-core` into `db`, `runtime-config` and `experiments`; Setups, Settings and the AI assistant UI are feature packages.
- Desktop game overlays for Windows are built behind the `gameOverlays` release flag and stay off in production builds until released.
- Moved user guides to top-level `user-docs/` so the website can publish them, rewrote them as short task-based pages with a Troubleshooting section and a Getting started page, a Stream overlays in OBS guide and an Experiments guide, and moved implementation detail to `docs/`.
- `bun run db:seed` takes under half as long: LMU capture verification, session processing and opponent indexing run alongside each other, LMU frame checks use a fast hash, and LMU recording parses a stable session context once instead of per frame. A default seed into a fresh `DATA_DIR` is cached locally and later runs restore it; `--no-cache` forces an import.
- Assetto Corsa EVO and F1 25 track scenes share one scene engine (wire contract, venue lifecycle, viewer stream) and decode on a pool of worker threads, so venue indexing and cell requests no longer wait behind decoding and another game's scene needs only its own file readers.
- The CI telemetry catalog check no longer fails when the base branch moves during a pull request run.
- Bundled iRacing track maps are stored as `.track.svg` files instead of JSON, matching other games' track assets.
- RaceIQ racing lines are stored in each track's SVG (and AC EVO free-roam routes in the map SVG) instead of separate JSON files; personal racing lines are written to SVG files in the data folder, with the database keeping only the file location and the laps each line was built from.
- UI screenshot captures moved out of the E2E suite into `apps/e2e/ui-screenshots/`, and PR screenshot comparisons now include the racing-line replay panels and RaceIQ racing line on track detail.
- Personal racing-line solver checks now run as in-memory unit tests on a decoded capture; the route integration tests and racing-line E2E spec only cover loading and lifecycle.
- E2E servers no longer detect games installed on the machine (`RACEIQ_DISABLE_INSTALL_DISCOVERY`), so install-dependent specs behave the same everywhere; scenery and installed-car specs check the asset request and the standard-replay fallback instead of decoding real game files, and multi-game replay specs run one test per game in parallel.
- Startup data repair runs as one pass per session, so RaceIQ no longer reads the same recording several times after an update.
- Track geometry for every game loads through one per-game provider, and all track assets and parsed positions share one real-world coordinate frame, so no code path mirrors coordinates; a test replays every committed recording fixture and fails if any lands mirrored on its track. F1 and Forza centerlines now come from the track SVGs instead of separate CSV files.
- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
- Personal racing lines pick the fastest of three solver approaches by predicted lap time and tune exit weighting per corner, with a speed model that no longer limits engine acceleration by cornering grip. A racing-line report, fitted on the same laps the app uses, and the `tracks:racing-line-compare` command compare solver approaches against recorded laps and game-supplied lines.
- Pull requests whose lockfile changes only follow their own package manifest edits no longer run every CI browser and render check.
- Diagnostics downloads now include `crash.log` and `launcher.log`, and the server log records every process exit code, main-thread stalls, and slow capture flushes and database writes, so unexpected shutdowns and freezes can be traced.
- Session capture files are now written and flushed on a worker thread so disk flushes can't stall live telemetry.
- Removed the bundled TUMFTM track data and the Forza track calibration, which are no longer needed now that track maps use game-native track limits.
- Windows updates now replace the bundled app data and native modules instead of leaving files from older versions behind; user data in `%APPDATA%\RaceIQ` is untouched.
- `bun run db:seed` now seeds an Assetto Corsa EVO Eifel Time Attack session with its recorded run.
- `bun run test:e2e --project=<name>` now starts only that project's servers, and `--workers=N` limits how many seeded servers start, so a single spec no longer boots every E2E server.
- ACC and Assetto Corsa Evo capture now reads the game's timing and position page on every sample, so captured frames no longer lag the game by up to two updates or skip updates.

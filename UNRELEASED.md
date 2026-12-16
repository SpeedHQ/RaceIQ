### Breaking
- Phone dashboard links moved from `/portable/combo-1` and `/portable/combo-2` to `/overlays/combo-1` and `/overlays/combo-2`; rescan the QR code or update saved bookmarks.

### Features
- OBS overlay widget URLs work without signing in, even with a dashboard password; anyone who can reach RaceIQ can view live telemetry, session recaps and track maps through them, but not change anything.
- Signed RaceIQ desktop apps for macOS (notarized) and Windows ship with each release and install new versions from the app bar's update dialog or the tray's "Check for updates…" item.
- Diagnostics exports now show whether RaceIQ runs in Docker, the desktop app or as a server.
- The macOS desktop app's title bar has Back, Forward, Home and Reload buttons and shows the current page title, also available from the Navigate menu (⌘[, ⌘], ⇧⌘H, ⌘R), so a page without its own navigation no longer strands you.
- In the desktop app, **Settings → General** has a "Keep running when window closes" switch, matching the tray option, so RaceIQ can keep recording in the tray after you close the window.
- The desktop app shows a system notification if RaceIQ stops unexpectedly, so you notice even when the window is hidden in the tray.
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
- RaceIQ Desktop is now available for Linux as an AppImage, and macOS releases also include the standalone RaceIQ server.

### Fixes

- RaceIQ no longer crashes on startup on Windows PCs that can't load the LMU telemetry database reader; only importing LMU `.duckdb` recordings is affected on those PCs.
- Compare, Replay and Spectate no longer freeze RaceIQ for several seconds while lap telemetry loads, so other pages and requests stay responsive.
- F1 25 braking and acceleration g-force now come from the right sensor axis instead of the car's vertical load.
- On Windows, a fresh RaceIQ install now starts at login as intended; updating keeps the start-at-login choice you made.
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
- The RaceIQ Docker image builds and publishes again; the v0.26.2 image was not published.

### Internal

- CI uses `actions/cache` v5, which runs on Node.js 24, removing the Node.js 20 deprecation warning from the Playwright seed and other cache steps.
- CI caches Rust dependencies and build output for the macOS and Windows desktop jobs on `main` builds; pull requests still build without the cache.
- The standalone server's Windows updater also accepts a `RaceIQ-Server-Setup-v*.exe` installer, so a later release can rename it.
- Startup logs and crash reports now record the RaceIQ version, OS, CPU model, core count and memory, and LMU DuckDB reader load failures are logged.
- Affected-test selection now follows narrower modules: LMU partition and frame headers, recording fixture frames, fixture paths and database initialization no longer pull unrelated code into test preloads, and backend integration tests no longer initialize every game server adapter globally.
- Affected test runs select fewer packages: settings, sessions and setups no longer depend on the full lap replay package, replay contracts live in a small `@raceiq/lap-replay-contracts` package, and root `package.json` edits rerun only tooling tests.
- Affected test runs now run only the test files whose imports or referenced worker and script paths reach a changed file inside each selected package; `bun run test:affected-replay` compares package-level and file-level selection over recent commits, and `bun run test:affected-canary` checks that skipped tests never load the changed files.
- Workspace dependencies now match real usage: test-fixtures readers declare it, unused workspace dependencies are gone, game-sdk, db and analysis-core no longer depend on AC Evo metadata, and release version bumps no longer rewrite the generated telemetry catalog.
- Telemetry catalog source hashes moved to `telemetry-catalog.provenance.json`, so parser edits that leave catalog content unchanged no longer change the runtime catalog, its content hash, or every test importing it; Raw Telemetry provenance tooltips no longer show the source hash.
- CI no longer runs the full verification inventory for `.github` edits outside the pull-request verification workflows, or for lockfile upgrades installed only for packages whose manifests changed.
- Only one RaceIQ server can use a data folder at a time; a second one exits with "RaceIQ server is already running".
- Desktop game overlays for Windows are built behind the `gameOverlays` release flag and stay off in production builds until released.
- Bundled iRacing track maps are stored as `.track.svg` files instead of JSON, matching other games' track assets.
- RaceIQ racing lines are stored in each track's SVG (and AC EVO free-roam routes in the map SVG) instead of separate JSON files; personal racing lines are written to SVG files in the data folder, with the database keeping only the file location and the laps each line was built from.
- UI screenshot captures moved out of the E2E suite into `apps/e2e/ui-screenshots/`, and PR screenshot comparisons now include the racing-line replay panels and RaceIQ racing line on track detail.
- Personal racing-line solver checks now run as in-memory unit tests on a decoded capture; the route integration tests and racing-line E2E spec only cover loading and lifecycle.
- E2E servers no longer detect games installed on the machine (`RACEIQ_DISABLE_INSTALL_DISCOVERY`), so install-dependent specs behave the same everywhere; scenery and installed-car specs check the asset request and the standard-replay fallback instead of decoding real game files, and multi-game replay specs run one test per game in parallel.
- Startup data repair runs as one pass per session, so RaceIQ no longer reads the same recording several times after an update.
- Track geometry for every game loads through one per-game provider, and all track assets and parsed positions share one real-world coordinate frame, so no code path mirrors coordinates; a test replays every committed recording fixture and fails if any lands mirrored on its track. F1 and Forza centerlines now come from the track SVGs instead of separate CSV files.
- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
- Personal racing lines pick the fastest of three solver approaches by predicted lap time and tune exit weighting per corner, with a speed model that no longer limits engine acceleration by cornering grip. A racing-line report, fitted on the same laps the app uses, and the `tracks:racing-line-compare` command compare solver approaches against recorded laps and game-supplied lines.
- Removed the bundled TUMFTM track data and the Forza track calibration, which are no longer needed now that track maps use game-native track limits.
- Windows updates now replace the bundled app data and native modules instead of leaving files from older versions behind; user data in `%APPDATA%\RaceIQ` is untouched.
- `bun run db:seed` now seeds an Assetto Corsa EVO Eifel Time Attack session with its recorded run.
- `bun run test:e2e --project=<name>` now starts only that project's servers, and `--workers=N` limits how many seeded servers start, so a single spec no longer boots every E2E server.
- ACC and Assetto Corsa Evo capture now reads the game's timing and position page on every sample, so captured frames no longer lag the game by up to two updates or skip updates.
- Updated workspace dependencies to their latest versions and adapted code to upstream API and typing changes.
- The release upgrade smoke test again prepares split recordings on releases that predate the separate database initialization module.

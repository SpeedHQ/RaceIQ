### Features
- macOS users can download a signed and notarized RaceIQ desktop app from each release, and install new versions from the app bar's update dialog or the tray's "Check for updates…" item.
- Diagnostics exports now show whether RaceIQ runs in Docker, the desktop app or as a server.
- The macOS desktop app's title bar has Back, Forward, Home and Reload buttons and shows the current page title, also available from the Navigate menu (⌘[, ⌘], ⇧⌘H, ⌘R), so a page without its own navigation no longer strands you.
- Track maps and Replay now show a racing line on every Forza Motorsport, F1 25 and Automobilista 2 track and on Assetto Corsa EVO Time Attack and sprint routes, where the game doesn't provide one; the Tracks page map and Replay can switch to the geometric racing line on tracks where the game provides its own, and the AI coach can measure your lap against it.
- Replay insights for Assetto Corsa Competizione, Assetto Corsa EVO and Forza Motorsport now flag laps where the car left the track, naming the corner and how long you were off.
- Replay for Assetto Corsa Competizione, Assetto Corsa EVO, Forza Motorsport, F1 25, Automobilista 2 and Le Mans Ultimate can show a personal racing line built from your own laps in that car, with marked brake, throttle-on and full-throttle points, callouts on the next ones showing the target speeds and the time you lose there, and a target speed trace, plus a corner-by-corner comparison and a car profile showing the grip, braking and acceleration limits the line was built from, with a cursor tracking the car during playback. The AI coach can also read this line, its corner targets and predicted lap time, and compare your lap against it.

- Sessions recorded before a lap detection or race result update are now updated automatically when RaceIQ starts, with progress shown in the corner instead of a prompt to confirm. AI reports for updated laps are kept and marked as out of date instead of being deleted.

### Fixes

- Compare, Replay and Spectate no longer freeze RaceIQ for several seconds while lap telemetry loads, so other pages and requests stay responsive.
- F1 25 braking and acceleration g-force now come from the right sensor axis instead of the car's vertical load.
- Suspension springs in the lap replay now stay attached to the car when it pitches, rolls or flips.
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

- Affected test runs select fewer packages: settings, sessions and setups no longer depend on the full lap replay package, replay contracts live in a small `@raceiq/lap-replay-contracts` package, and root `package.json` edits rerun only tooling tests.
- Affected test runs now run only the test files whose imports or referenced worker and script paths reach a changed file inside each selected package; `bun run test:affected-replay` compares package-level and file-level selection over recent commits, and `bun run test:affected-canary` checks that skipped tests never load the changed files.
- Workspace dependencies now match real usage: test-fixtures readers declare it, unused workspace dependencies are gone, game-sdk, db and analysis-core no longer depend on AC Evo metadata, and release version bumps no longer rewrite the generated telemetry catalog.
- Telemetry catalog source hashes moved to `telemetry-catalog.provenance.json`, so parser edits that leave catalog content unchanged no longer change the runtime catalog, its content hash, or every test importing it; Raw Telemetry provenance tooltips no longer show the source hash.
- Bundled iRacing track maps are stored as `.track.svg` files instead of JSON, matching other games' track assets.
- RaceIQ racing lines are stored in each track's SVG (and AC EVO free-roam routes in the map SVG) instead of separate JSON files; personal racing lines are written to SVG files in the data folder, with the database keeping only the file location and the laps each line was built from.
- UI screenshot captures moved out of the E2E suite into `apps/e2e/ui-screenshots/`, and PR screenshot comparisons now include the racing-line replay panels and RaceIQ racing line on track detail.
- Personal racing-line solver checks now run as in-memory unit tests on a decoded capture; the route integration tests and racing-line E2E spec only cover loading and lifecycle.
- E2E servers no longer detect games installed on the machine (`RACEIQ_DISABLE_INSTALL_DISCOVERY`), so install-dependent specs behave the same everywhere; scenery and installed-car specs check the asset request and the standard-replay fallback instead of decoding real game files, and multi-game replay specs run one test per game in parallel.
- Startup data repair runs as one pass per session, so RaceIQ no longer reads the same recording several times after an update.
- Track geometry for every game loads through one per-game provider, and all track assets and parsed positions share one real-world coordinate frame, so no code path mirrors coordinates; a test replays every committed recording fixture and fails if any lands mirrored on its track. F1 and Forza centerlines now come from the track SVGs instead of separate CSV files.
- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
- Pull requests whose lockfile changes only follow their own package manifest edits no longer run every CI browser and render check.
- Diagnostics downloads now include `crash.log` and `launcher.log`, and the server log records every process exit code, main-thread stalls, and slow capture flushes and database writes, so unexpected shutdowns and freezes can be traced.
- Session capture files are now written and flushed on a worker thread so disk flushes can't stall live telemetry.
- Removed the bundled TUMFTM track data and the Forza track calibration, which are no longer needed now that track maps use game-native track limits.
- Windows updates now replace the bundled app data and native modules instead of leaving files from older versions behind; user data in `%APPDATA%\RaceIQ` is untouched.
- `bun run db:seed` now seeds an Assetto Corsa EVO Eifel Time Attack session with its recorded run.
- `bun run test:e2e --project=<name>` now starts only that project's servers, and `--workers=N` limits how many seeded servers start, so a single spec no longer boots every E2E server.
- ACC and Assetto Corsa Evo capture now reads the game's timing and position page on every sample, so captured frames no longer lag the game by up to two updates or skip updates.

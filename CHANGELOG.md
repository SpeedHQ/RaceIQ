## v0.29.0 - 2026-12-24

### Features

- Session analysis now opens on a Debrief showing your result, what to work on next, where you lost time, and your pace, with detected issues, tires and stint trends on the same page.
- Opening Analyse from a session now lets you choose up to 10 laps first, in a clearer lap picker with one-click fastest-lap options.
- Live radar: adjust proximity-radar sensitivity and maximum beep frequency from the radar widget, and beep volume from Settings → Audio; default radar sensitivity and beep rate are slightly lower.
- Race Engineer: Infers cars who skip track or have had few incidents with graded medium or high risk are called out briefly by colour ("orange risk" or "red risk") when within five seconds.
- Race Engineer: set the spotter, race engineer and flag callouts separately for each game; in Le Mans Ultimate, also choose yellow flags for all sectors, your sector and the next, or your sector only.
- Race Engineer: Le Mans Ultimate: cars from another class closing in from ahead or behind are now called out, and a faster class coming up behind is called from about three seconds away.
- Race Engineer: Le Mans Ultimate: slow and stopped cars ahead are now called with their side of the track, and every game gives a distance down to 50 metres.
- Race Engineer: Cutting the track or breaking track limits is now called out once per lap, with a reminder to keep it clean.
- Race Engineer: AC Evo: places gained and time left in online timed races are now called out, and the final lap is called as you start it, including when the race runs a lap longer than the clock.
- Driver Profile: see your career record, a six-trait driving style graph, your strength and next focus, recurring faults with optional AI suggestions, and your pace trend over the last 90 days.
- Track details: the map now shows the track edges when the racing line is on.

### Fixes
- RaceIQ now uses less memory at startup while it processes saved sessions after an update.
- Fixed overlays and live data freezing briefly when a lap finishes in Assetto Corsa Competizione and Assetto Corsa Evo.
- Fixed sessions closing before their last lap finished saving in Forza Motorsport, F1 25, Automobilista 2, Le Mans Ultimate, and iRacing.
- Pages and session tabs now open immediately while telemetry is still loading.
- Session recaps now show lap times, consistency, lap counts, and weather without waiting for telemetry to load.
- Race Engineer: a flag call no longer cancels the lap time waiting to be spoken.
- Reprocessing a session that is still recording is now refused, instead of failing or dropping its newest laps.
- Fixed front-wheel steering direction in live analysis and lap replay across simulators.

- F1 recordings now display the 2025 Formula 2 team names for car IDs 465 through 475.
- Le Mans Ultimate: Track Map, Segments, and Car Damage overlays now load on tracks that share a display name across layouts, and Car Damage marks flat and detached wheels.
- Le Mans Ultimate: the Relative and Flags overlays now work; Relative names the cars next to you and Flags shows the colour for the sector you are in.
- Le Mans Ultimate: the ERS overlay now shows battery charge, virtual energy and regenerative power.
- Track Map overlay: the **Proximity** view is now zoomed in twice as far by default, and a slider sets how close it is.
- Le Mans Ultimate: recordings now reach the selected recording frequency, up to 100 Hz.
- Le Mans Ultimate: other cars now move smoothly on the live track map and radar.
- Le Mans Ultimate: the proximity radar, its beeps, and spotter callouts are now off during qualifying.
- Fuel and tyre laps-left estimates no longer jump to huge numbers after a lap that was only partly recorded.
- Race Engineer: Le Mans Ultimate: your track cuts are now called out, opponents who cut the track are graded for risk, and gap callouts for the car ahead now work.
- Race Engineer: Le Mans Ultimate hazard callouts now work in practice, qualifying, and race sessions, and spotter callouts in practice and race sessions.
- Race Engineer: Le Mans Ultimate yellow flag callouts now name active sectors and call out a cleared sector.
- The home dashboard no longer flickers after each lap, and the session list loads faster when you have many saved sessions.
- AC Evo: sector times and the Segments overlay now work when a session starts while the track is still loading.
- AC Evo: the Relative overlay now shows the gaps to the cars ahead and behind.
- AC Evo: Brake points and Throttle pickup now follow the RaceIQ racing line on free-roam routes.
- Race Engineer: bodywork damage is now announced even when the crash also causes suspension damage, and further heavy damage to a bodywork zone already reported is called out again.
- Race Engineer: slow-car, stopped-car and incident warnings are now a few words long, such as "Caution left side, four hundred metres", start without delay, cut off other callouts and no longer wait out about a second of silence after the previous one, so you hear them before you reach the car. Incidents are called within 500 m, however long ago they started, and name the clear gap instead of the incident side.
- Race Engineer: gap callouts for the car ahead now stay quiet when you are within a second of it.
- Race Engineer: AC Evo: practice and qualifying now call your new position when your own lap moves you up.
- Race Engineer: AC Evo: gap callouts no longer go quiet when the car ahead or behind changes its line between laps.
- Race Engineer: AC Evo: mid-lap pace is now called from lap two even if you waited in the pits first, and also on laps invalidated for track limits.
- Race Engineer: AC Evo: gap, risk and incident callouts no longer name the wrong car after someone leaves the session.
- Race Engineer: AC Evo: cars at normal racing speed, including cars rejoining the track, are no longer called slow, stopped or crashed.
- Race Engineer: AC Evo: places gained on the first lap of an online race are now called.
- Race Engineer: stopped cars sitting on track are now called out even when they never moved, and stopped-car warnings have the highest priority.
- Race Engineer: stopped or slow cars ahead are now called out up to eight seconds ahead, including cars moving back onto the track from the run-off.
- Race Engineer: gap callouts ignore off-track and pit cars, repeat only when the gap keeps changing in the announced direction, give the change and the total gap to the car ahead in one short sentence, read repeated gaps briefly as "Now ... gap" with minutes and seconds, and omit gap-change rates that exceed the current gap.
- Race Engineer: F1 25: the proximity radar and spotter now work.
- Race Engineer: iRacing: the spotter, flag, and gap callouts now work during races, and full-course cautions quiet the spotter instead of blue flags.
- Race Engineer: iRacing: yellow, blue, and black flags are now called out.
- Race Engineer: Assetto Corsa Competizione: penalty and rain callouts now work.
- Race Engineer: Automobilista 2: the finish callout now works.
- Race Engineer: Forza Motorsport, Automobilista 2, and Le Mans Ultimate: lap times are now called once per lap, pit laps without a time stay silent, and in Automobilista 2 and Le Mans Ultimate invalid laps get their time too.
- Race Engineer: Assetto Corsa Competizione and F1 25: tyres that are already hot on the first lap are now called out.
- Race Engineer: F1 25 and iRacing: final-lap and green-flag callouts no longer play outside races.
- Race Engineer: Le Mans Ultimate: formation and green-flag callouts now work at race starts.
- Race Engineer: AC Evo: cold and overheated tyres are now called out, with cold tyres called from the first lap.
- Race Engineer: AC Evo, Le Mans Ultimate, F1 25, and iRacing: pace callouts now compare your current lap with your previous one, skipping invalid and pit laps; AC Evo races still count laps with a track cut.
- Race Engineer: AC Evo: gap callouts now use the time between cars at the same point on track, so slow corners no longer trigger false gap changes.
- Race Engineer: AC Evo: low-fuel warnings no longer play while the car is being fuelled on the grid, and save-fuel advice no longer plays after race time runs out.
- Race Engineer: a white flag right after a slow-car warning is no longer called separately.
- Race Engineer: damage to several parts in one crash is now a single call instead of one per part.
- Race Engineer: time-remaining and final-lap callouts no longer play while you are in the pits.
- Race Engineer: places gained while you are parked or in the pits are no longer called out, and places gained because other cars left the race are called without "nice pass" praise. Automobilista 2 and Forza Motorsport do not report other cars, so they always get just the position.
- Race Engineer: battles between cars ahead are now called out only when they are within 10 seconds; further away, you hear the gap to the next car instead.
- AC Evo: the opening lap of a race is now saved as its own lap instead of being merged into lap 2.
- Proximity radar and spotter: F1 25, AC Evo, and Le Mans Ultimate: cars on another track level, such as a bridge, are now ignored.
- AI: RaceIQ now tells you when OpenRouter needs an API key, and when an API key could not be saved.

### Internal

- Game-specific lap lifecycle rules now live in each game's lap policy instead of the shared lap engine; long Forza pauses no longer log a false new session.
- UI change comments on pull requests now cover the session Debrief, Analyse, and Coaching pages.
- `bun run dev:tauri` serves production React without devtools, so overlays stay smooth beside a game. Client edits reload the page; use `bun run dev` for Fast Refresh.
- The desktop app reloads its hidden audio window and overlays when their page fails to load, so callouts return after a development server restart.
- Client warnings and errors in the server log now include `clientSource`, the file, line and function they came from.
- Overlays no longer log "Maximum update depth exceeded" on every live telemetry frame.
- Race Engineer coverage no longer lists callouts that cannot fire in ACC, Automobilista 2, F1 25, Forza Motorsport, and iRacing, and a test fails when a supported callout depends on telemetry the live frame does not carry.
- Isolate the legacy LMU opponent-removal integration test from background indexing and keep seeded LMU opponent-index dependencies stable across Playwright lanes. Stabilize Playwright checks for Forza tune cloning and F1 Spectate layout.
- Test recordings and other files of 5 MB or more now live in the public SpeedHQ/raceiq-fixtures repository and are downloaded only when needed.
- Release builds now download every recording the Windows database upgrade check needs.

## v0.28.0 - 2026-12-20

### Features

- Race Engineer and spotter speak German, French, Italian, Spanish, Portuguese or Dutch, following the app language or a Callout language you pick; install, remove and update each language's voices (shared by every RaceIQ install on the PC) in Race Engineer settings, which also install Pocket TTS for you. They call far more: personal bests and pace encouragement, positions gained, gap trends and neighbours' lap times, battles ahead, heavy traffic, slow or stopped cars and crashes elsewhere on track, mechanical flags and finishing positions, and the spotter also calls cars left and right in F1 25 and AC Evo. Coverage now includes Le Mans Ultimate, Automobilista 2, iRacing and Forza Motorsport with lap time, fuel, tyre, position and flag calls from fuel per lap measured on your clean laps, and AC Evo races give every driver a risk level (clean to high) on the Relative and Radar overlays, called out with which side a stopped car or pile-up is on and where the gap is.
- Live sessions show the last and best lap of the cars ahead and behind next to yours and the fastest in your class in F1 25, ACC, iRacing, Le Mans Ultimate and AC Evo; the Relative overlay shows who is gaining, in seconds per lap.
- Game overlay editor: preview of your screens, snapping, multi-select with Ctrl+click, per-widget transparency, widget search, and right-click to centre, disable or delete. Alt+1 in game hides, edits and shows the overlay; the in-game Menu button opens a fuel calculator.
- New overlay widgets: Proximity radar, Segments, Electronics (TC, ABS and intervention for ACC and AC Evo), Pit window, Race, and separate Fuel gauge and Tire gauges, plus an AC EVO race starter layout; car damage shows for ACC, AC Evo and F1 25 (also on the ACC and AC Evo live dashboards), overlays stay visible when a race loads, and race panels show the game's own sector times in F1 25, ACC, AMS2 and Le Mans Ultimate.
- Desktop game overlays on Windows show your widgets over borderless or windowed games: Edit layout (Ctrl+Shift+O) adds, drags, resizes and saves widgets, layouts are saved per game with Race and Practice starters, and Brake points, Throttle pickup and Pit estimate widgets compare against a per-widget reference.
- Brake points and Throttle pickup count down to the next braking or throttle point against your chosen reference, including the RaceIQ optimal racing line, with four beeps for braking, and show how much earlier or later you acted. The braking and throttle-on points may not be exact for every turn yet, so use them as a reference for now; Brake points reports each corner, and Track map has a Map zoom option and labels cars by slot when the game reports no position.
- New proximity beeper plays a tone that speeds up as a car alongside gets closer, reacts the moment a car closes in, measures body-to-body gaps with a range that shrinks as you slow, stops when you leave a session or the server disconnects, and has its own volume; it pairs with the new Proximity radar overlay, which shows the cars around you from above, outlines the beeping range while editing, and warns when one is alongside.
- Settings → Sound has a separate Brake countdown volume slider, louder by default, with a preview button.
- On Session Analyse and the Pit Crew dashboard, see per-stint fuel use and average tire wear, kept across sessions and restarts and used to estimate pit stops.
- The live dashboard shows race time left for AC Evo, ACC, F1 25 and iRacing, and the pit estimate uses it to show laps to go, fuel to finish and when no stop is needed.
- In Settings, automatic iRacing capture now lives on the iRacing entry under Games.
- Replay spectate shows the installed Forza Motorsport track scenery, with textured road, kerbs, grass and billboards, and the lap's own car model, like AC EVO and F1 25.

### Fixes

- AC Evo: pit estimates and strategy callouts work when a session starts during track loading; online sessions that return to qualifying are no longer labelled races; the live map finds your car straight away, draws Nürburgring Tourist with turn-by-turn segment times, and no longer marks another driver as you; replays show the installed 3D scene at Spa-Francorchamps, Sebring and Watkins Glen and every installed car except the Morgan Super 3; closing or stopping a session that began before a Nürburgring route was recognised no longer crashes; the standings card is no longer labelled "ACC standings".
- The live delta to your best lap stays blank on an out lap from the pits instead of showing a meaningless gap.
- Recordings save, close and replay correctly on Windows, storage upgrades no longer fail while showing progress, startup cleanup skips sessions created while RaceIQ is opening, and startup no longer re-checks unplayable old sessions.
- Starting a new session no longer creates a speculative lap boundary in the preceding recording.
- Keep ACC laps readable and exportable when recordings include opponent data.
- Restore more AMS2 track outlines and display AMS2 track lengths to three decimal places.
- Forza replay uses the bundled car without a server error when the game is not installed.
- In Settings, the Connection page now explains that Forza Motorsport and F1 25 share the same UDP port.
- Going back to Home from a game page no longer shows an error screen.

### Internal

- Keep experimental Gran Turismo 7 support disabled unless explicitly enabled.
- Race planner (Race strategy page, live plan card, Race Strategist chat, automatic AC Evo plans, Race Engineer plan announcements, overlay planner tab) is behind a `racePlanner` flag, off in release builds.
- F1 25 experiments are on in development and CI builds and off in release binaries; Live Spotter and Race Engineer radio (voice packs, radio static, damage and pace callouts, Engineer Replay, background playback, custom voice samples) are on in every build. Every line is synthesized live by Pocket TTS with varied natural wording, simultaneous callouts are spoken as one message, and the code lives in `@raceiq/live-engineer` and `@raceiq/live-engineer-core`.
- Race event detection runs independently of callout rules; events are declared per game in `packages/live-engineer-core/src/race-events/`, which generates `docs/reference/race-engineer-coverage.html`; CI fails when the generated files are stale.
- Race strategy and Race Engineer events flow through `@raceiq/event-pipeline`; a dev Speech → Event Queue page shows the pending callout queue and recent decisions. Race strategy's engine moved to `@raceiq/race-strategy-core` and was split into smaller units for the Fallow audit; game overlays moved to `@raceiq/overlays`.
- Upgrade Bun and its type definitions to 1.5.0 across local tooling, containers, and CI, compile the server binary ahead of time with `bun compile`, and replace `fflate` with Bun's native ZIP support.
- Faster CI: one Bun package cache per platform, lighter E2E shard checkouts and artifacts, API-only and pure-logic E2E checks moved to Bun tests, recordings parsed once, and browser import E2E specs use one-lap slices.
- Affected test selection no longer selects every directory-scanning test for root files such as `UNRELEASED.md` or common basenames, and follows `bun run <script>` calls to the script's entry file; recent commits select about a third fewer integration and unit tests.
- Test fixtures: recording fixtures prepare from a fresh checkout, the legacy LMU opponent-removal test is isolated from background indexing, and game recording tests register the strategy runtime through a shared preload.
- `bun run dev` runs the crash-handling bootstrap, so fatal dev-server errors land in `data/crash.log`; the Windows desktop app copies backend crash output into `raceiq.log` with memory use at startup and on main-thread stalls.
- Local dev worktrees share one Turbo cache in the OS temp directory (CI unchanged); `bun run turbo:clean` deletes it.

## v0.27.0 - 2026-12-16

### Breaking
- Phone dashboard links moved from `/portable/combo-1` and `/portable/combo-2` to `/overlays/combo-1` and `/overlays/combo-2`; rescan the QR code or update saved bookmarks.

### Features
- OBS overlay widget URLs work without signing in, even with a dashboard password; anyone who can reach RaceIQ can view live telemetry, session recaps and track maps through them, but not change anything.
- Signed RaceIQ desktop apps for macOS (notarized) and Windows ship with each release and install new versions from the app bar's update dialog or the tray's "Check for updates…" item.
- Diagnostics exports now show whether RaceIQ runs in Docker, the desktop app or as a server.
- The macOS desktop app's title bar has Back, Forward, Home and Reload buttons and shows the current page title, also available from the Navigate menu (⌘[, ⌘], ⇧⌘H, ⌘R), so a page without its own navigation no longer strands you.
- In the desktop app, **Settings → General** has a "Keep running when window closes" switch, matching the tray option, so RaceIQ can keep recording in the tray after you close the window.
- The desktop app shows a system notification if RaceIQ stops unexpectedly, so you notice even when the window is hidden in the tray.
- The sidebar's Portable button is now Overlays; it switches the sidebar to Home, Dashboards and Streaming pages. New Relative, Delta, Session and Flags widgets join the Streaming page.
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
- Desktop game overlays for Windows are built behind the `gameOverlays` release flag and stay off in production builds until released: on-screen widgets over borderless or windowed games while the game is in front, Edit layout (Ctrl+Shift+O) to add, drag, resize and save widgets, named per-game layout presets with Race and Practice starters, and Brake points, Throttle pickup and Pit estimate widgets against a per-widget reference lap.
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

## v0.26.2 - 2026-12-12

### Features

### Fixes

- Suspension springs in the lap replay now stay attached to the car when it pitches, rolls or flips.
- RaceIQ no longer shuts down mid-session when saving a lap or starting a session on slower disks, which previously required restarting RaceIQ.

### Internal

- Pull requests whose lockfile changes only follow their own package manifest edits no longer run every CI browser and render check.
- Diagnostics downloads now include `crash.log` and `launcher.log`, and the server log records every process exit code, main-thread stalls, and slow capture flushes and database writes, so unexpected shutdowns and freezes can be traced.
- Session capture files are now written and flushed on a worker thread so disk flushes can't stall live telemetry.

## v0.26.1 - 2026-12-12

### Features

### Fixes

- AC Evo Time Attack: restarting the activity now records the restarted run as a new lap, and marks the abandoned attempt as restarted instead of car reset.

### Internal

- Replaced the AC Evo Eifel Time Attack test recording with a smaller one that covers Restart Activity and car resets.

## v0.26.0 - 2026-12-12

### Features
- Assetto Corsa EVO adds car images, Eifel Free Roam, and Time Attack and sprint race recording with searchable route maps, per-run pages, checkpoint replay with corner segments and Eifel scenery, and a latest-run card on Home; runs with a car reset don't count as your best, and newer cars and track layouts are recognised.
- The track Laps page now shows how your pace, sectors and consistency change from session to session, groups laps by session, scrolls through long lap lists with the filters and column headers kept in view, shows consistency over your last 100 laps with a change since your first session, lets you jump to the laps behind your theoretical best, keeps its layout when no laps match, and shows and filters by car class and tyre compound when the game reports them. Session lap tables also show the tyre compound, including for laps recorded before this update.
- In Replay and Compare’s Spectate view, show installed Assetto Corsa EVO and F1 2025 scenery in an optional black wireframe style that highlights kerbs and leaves out trees.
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

### Internal
- Dump mode writes `.riqdump` files that also hold the game's raw output 1:1 (full shared-memory pages for ACC, AC Evo and LMU, raw SDK bytes for iRacing), so fields a game adds later can be extracted from old dumps. Raw capture is dump-only; production processing is unchanged, and legacy `.bin` dumps still replay. New recording fixtures must be `.riqdump` captures: `bun run fixtures:create` rejects legacy dumps, and existing `.bin` fixtures stay only for the tests that already use them.
- Development startup and translation edits no longer wait on full Paraglide type generation; messages are ready in about a second and declarations follow in the background.
- Recording E2E suites run game packages in parallel. Local browser E2E gives each worker its own seeded server, boots all servers concurrently, reuses the seeded snapshot until seed inputs change (run output no longer counts as a seed input), skips the production build when its inputs are unchanged, and skips traces unless `PW_TRACE` is set; E2E servers no longer poll for running games. CI sizes seeded browser shards from measured project times, can set Playwright workers per shard, and the slowest browser tests share imports, batch cleanup and drop redundant reloads and waits.
- Workspaces declare the dependencies they import, lint through one shared `oxlint` install, and carry boundary tags that `bun run lint` now enforces with `turbo boundaries`; cross-package imports go through package exports. Every workspace lives under `apps/` (client, backend, desktop, e2e) or `packages/` (including `backend-core`, `shared`, and `tooling`). Game packages build against new `game-sdk` and `game-kunos` packages with host-injected ports instead of the backend core, and shared test and browser-test helpers live in `test-support` and `e2e-support`, with test preloads declared per package. Shared test data lives in `test-fixtures`; the database, runtime configuration and experiment analysis are split out of `backend-core` into `db`, `runtime-config` and `experiments`; Setups, Settings and the AI assistant UI are feature packages.
- CI runs unit, tooling and integration tests as parallel jobs, and backend integration tests run as four concurrent shards, each with its own data directory.
- The desktop shell stops the backend gracefully on Windows through a stdin shutdown command, and the native source supervisor stops injected sources under E2E so LMU dumps finalize.
- Moved user guides to top-level `user-docs/` so the website can publish them, rewrote them as short task-based pages with a Troubleshooting section and a Getting started page, a Stream overlays in OBS guide and an Experiments guide, and moved implementation detail to `docs/`.
- `bun run db:seed` takes under half as long: LMU capture verification, session processing and opponent indexing run alongside each other, LMU frame checks use a fast hash, and LMU recording parses a stable session context once instead of per frame. A default seed into a fresh `DATA_DIR` is cached locally and later runs restore it; `--no-cache` forces an import.
- Assetto Corsa EVO and F1 25 track scenes share one scene engine (wire contract, venue lifecycle, viewer stream) and decode on a pool of worker threads, so venue indexing and cell requests no longer wait behind decoding and another game's scene needs only its own file readers.
- The CI telemetry catalog check no longer fails when the base branch moves during a pull request run.
- The release upgrade smoke runs against releases from before the workspace move and skips imported .ibt sessions when verifying per-lap captures, and release E2E covers Eifel without an installed game, Space on focused Spectate controls, and the F1 live ERS gauge.

## v0.25.0 - 2026-12-07

### Features
- In Lap Chat and on the Compare page, ask AI about your driving without generating a report first.
- On the Compare page, AI answers use measured differences between the two selected laps instead of individual lap reports.
- In Lap Chat and Driver Coach, corner advice uses your fastest measured pass through each corner as the reference.
- The AI Chat footer shows the reasoning level beside the model name for OpenAI and ChatGPT subscriptions.
- In Replay and Compare’s Spectate view, load real track and car assets from installed copies of Assetto Corsa EVO and F1 2025 into the 3D scene.
- In Settings → Games, see which games RaceIQ detected and update the install folders used by Replay and Spectate.
- In single-lap Replay, compare your driving line with the track’s racing line when available.
- In Replay and Compare’s Spectate view, show short or full-lap tire trails and color driving lines by recorded energy telemetry when available.
- In Replay and Compare’s Spectate view, tracks and cars follow recorded hills in every game except iRacing, and car bodies pitch, roll and bounce on their recorded suspension while the wheels stay on the road.
- In Replay and Compare’s Spectate view, AC EVO suspension springs turn red at the bumpstop from the setup linked to the lap or its experiment, or the car’s default setup.
- In Replay and Compare’s Spectate view, drag a panel tab above or below another panel to stack them in one column, and drag the divider to resize them. On desktop, RaceIQ saves the panel arrangement with your settings, so it carries over to other browsers.
- In Settings → AI, pick Unsloth Studio's downloaded models at a specific quantization.
- In Compare’s Spectate view, each car is tinted with its lap’s colour so you can tell car A from car B.
- In Replay and Compare’s Spectate view, input walls draw throttle and brake as separate lines beside a grey driving line, rising with every recorded pedal reading; switch them off from the Inputs focus menu to return to the single input-coloured line. The view lock now keeps the camera wherever you orbit it around the car.

### Fixes
- The "Race results need recalculation" prompt no longer gets stuck at "0 of N sessions" and now closes once recalculation finishes.
- Automobilista 2 suspension no longer shows compression and extension reversed in the 3D car views, and its suspension bars now use the corrected travel range.
- On the Session Analyse Overview, keep completed lap maps intact when selected with an unfinished session tail.
- Save AMS2 inlaps when the game clears the lap timer at pit entry, and keep complete timed laps from being mislabeled as outlaps.
- F1 25 uses the game’s track boundaries without fitting them to live laps; only Forza Motorsport accepts calibration from a recorded lap.
- AC EVO front wheels steer in the recorded direction in 3D views and the Car layout panel.
- ACC steering traces and steering wheel readouts show right turns as positive, matching other games.
- Wheelspin detection in corners no longer flags the outside wheels by mistake. Lap insights are recalculated.
- Le Mans Ultimate track maps on the Tracks page are no longer mirrored, and alternate layouts such as Bahrain Outer show their own start line and corners.
- Open recorded laps faster and use less memory on the session replay page. Existing recordings need no conversion.
- Spectate loads recorded motion for both laps before detailed telemetry. Seeking and playback keep their position as detail arrives. Existing recordings need no conversion.
- In Compare's Spectate view, circuit overview segment labels no longer draw stray lines off the map, and every segment can be clicked to seek.
- Defer comparison charts until Focus View opens. Production builds load route components on demand.
- Saved AI lap reports stay visible after updates, with a notice and a Regenerate button when they were made from older lap data.
- AI chats on local OpenAI-compatible models such as Qwen no longer get stuck thinking without an answer or tool calls.
- Spectate zoom stays where you scroll instead of snapping between the close-up and the circuit overview.
- Pages no longer crash with a "removeChild" error when the browser's built-in page translation is turned on.
- Le Mans Ultimate sessions recognise the car when its livery is entered for a different event, so Replay no longer asks you to assign the car and track.
- The Replay circuit overview still shows the track map for laps where the car reversed after a spin or stop.
- Le Mans Ultimate replays no longer show the track mirrored, and wheels spin forward while the car drives forward.
- In Replay and Compare’s Spectate view, resize the rightmost desktop panel from its right edge when several panels are open.
- Assetto Corsa Evo track boundary lines are now correct.
- On Windows, removing opponent data from Le Mans Ultimate sessions no longer fails when a lap from that session is open.
- Le Mans Ultimate laps open faster in Replay and Spectate, especially later laps of long sessions, and download far less data.
- Recorded Le Mans Ultimate opponent data now takes a few megabytes of disk per session instead of several gigabytes, opens about ten times faster in Compare and Replay, and is available for long races with large grids; existing sessions are converted automatically in the background, starting with sessions you record, import or open, then newest first.
- A dismissed historical lap classification notice stays closed after reloading the page.

### Internal
- Run the slow affected-selection tests as their own cached task and stop running tooling tests in the pre-commit hook.
- Run macOS desktop CI on an available GitHub-hosted runner and remove a telemetry catalog check that pinned descriptive wording rather than behavior.
- AI agents answer from measured lap evidence tools (corner and sector summaries, detector findings, driver inputs at corner landmarks, segment gaps and line comparisons) instead of raw lap traces.
- The telemetry catalog lists angular velocity in rad/s instead of m/s.
- The Dev page's Replay Travel tab compares the previous and current replay suspension animation for any recorded lap.
- Single-lap reports take wheel temperature peaks and aid-intervention findings from telemetry detectors.
- Skip macOS desktop CI for pull requests that do not change the native host or its packaging inputs.
- Browser e2e CI reuses the seeded database when seed inputs are unchanged, and E2E tests no longer count seeding in test time.
- Fix Playwright E2E tests for opponent cold-load startup, LMU opponent heights, and paused Spectate rendering.
- `bun mastra:studio` connects to the running development backend for the current checkout without manual URL or API prefix configuration.
- With `bun dev`, Mastra Studio shows saved model-eval datasets and experiments from the development data directory.
- PR screenshot comparisons render both revisions with the same seeded data, community setups, and page readiness checks, including pull requests that add database migrations.
- `db:seed` prepares lap files without opening a database and runs migrations only on the destination database.
- Store non-LMU demo recordings as sparse fixtures and restore raw recordings for replay tests.
- Store the LMU cold-load recording as a sparse fixture for browser seeds and replay tests.
- Store the full LMU multiplayer demo recording as a sparse fixture.
- Remove the legacy recording layout option from `db:seed`.
- The `tunes` browser job restores the shared seeded database instead of re-importing every demo fixture.
- The seeded database upgrade CI check retries transient `git fetch` failures.
- The server logs the caller and wait queue when a database write holds the write slot for more than 2 seconds.
- Affected CI test selection no longer reruns every package's tests when live-pipeline or AI tuning code changes; only tests that import the changed code run.
- Track segment alignment checks and generated SVG renders cover Forza Motorsport only; other games use native track coordinates.
- Local browser test launchers restore the preseeded database like CI, the Playwright seed imports only two LMU laps, the migration dialog browser test uses API fixtures instead of building an old release, and browser tests no longer exercise the recording split migration.
- Historical lap classification re-detects laps with the same replay as session reprocessing, so recordings from the current version keep matching after a classification update.
- The iRacing and AMS2 feature flags are removed; both games are always enabled. F1 25 experiments keep their flag.
- Agent setup adds fallow code-quality checks that run before commits and pushes.
- Slow backend and LMU integration tests reuse migrated database templates, cached capture fixtures and shorter replays; pure-logic tests moved from the serial integration suite to the unit suite, and redundant or echo-only tests were removed. The Mastra evaluation persistence check runs only through `bun run test:ai` on a dev machine. Mastra observability uses the same DuckDB version as Le Mans Ultimate imports, so both load in one process. The Windows diagnostics report gathers hardware details in one PowerShell call.
- Marketing screenshots are captured at 1920×1080 and include Compare’s Spectate view; capturing it needs `F1_25_DIR`.
- `db:seed --games lmu` runs about a third faster: the opponent index reads the recording once, and capture reading no longer recopies large frames.
- `db:seed` prepares every recording fixture in parallel, overlaps LMU opponent indexing with the last fixture's processing, and only the server polls for running games. LMU opponent index v2 stores zstd-compressed 1024-frame blocks, writes repeated opponent and session data once per block, and keeps lap facts only in lap summaries.

## v0.24.1 - 2026-11-28

### Features

### Fixes
- Start a new ACC recording and show the correct live track when switching circuits without closing the game.
- In Lap Replay, align ACC and AC Evo lap paths with track outlines and boundaries, including partial ACC laps.
- In ACC Lap Replay, show steering inputs in the same direction as the driver's wheel.
- In ACC Lap Replay, place 3D traction history on the correct side of both axles.
- In F1 Lap Replay, show wheel telemetry, suspension movement, and traction history on the correct side of the car.

### Internal
- Reduce rendering work during Lap Replay playback by updating overview car markers independently and skipping offscreen 3D line segments.
- Serialize Paraglide generation and update generated files in place to avoid Windows directory replacement failures. Use relative archive paths for affected CI verification.

## v0.24.0 - 2026-11-26

### Features
- Use your ChatGPT subscription with RaceIQ and choose from GPT-6 and newer models. AI Chat shows the selected model and its input limit when known.
- AI Chat keeps Send beside the message field and puts Compact & New chat in the Chat actions menu.
- Record and replay F1 2026 Season Pack telemetry, including its new cars and circuits, energy recovery, active aero, and overtake data.
- Show F1 2026 ERS mode, energy availability, active aero, and overtake data in live telemetry and lap analysis.

### Fixes
- Show the full recorded AC Evo lap in Replay when the lap timer briefly jumps backward.
- Restore replay links for laps in older AMS2 and AC Evo recordings.
- Show the correct gear in the Portable Combo dashboard for Automobilista 2.
- Keep recording telemetry when a possible lap start is never confirmed.
- Retry temporary Claude service failures during analysis without waiting through long rate-limit windows.
- Preserve Automobilista 2 parser state when splitting recorded sessions into laps, allowing seeded sessions to migrate and replay correctly.
- Show session types for all supported games on the Sessions list and remove the repeated session type from expanded lap rows.
- Show the correct session type on the Sessions page for recorded and imported AC EVO sessions, even when the game reports its name late. Prevent pit results from marking a second lap as an out-lap.
- Open the macOS app even when another service is using the default RaceIQ dashboard port.
- Keep one full F1 lap replay when a flashback crosses the finish line and you drive across it again.
- Keep F1 replay from the start of the lap through the last recorded point after a mid-lap flashback, even if you quit before the finish.
- Correct F1 brake-bias percentages in Replay and align F1 car wheels and track overviews with replay orientation.
- Keep F1 races in the same session when telemetry briefly reports a zero session UID.
- Show the reason and launcher log location when RaceIQ fails to start on Windows, even if the backend never writes a log.

### Internal
- Move AI prompts and provider runtime into the assistant workspace package and consolidate provider registration, including ChatGPT subscriptions.
- Allow CI replay WebGPU tests to use software adapters; hardware coverage is not guaranteed.
- Require an explicitly configured model for AI evaluation runs.
- Keep ongoing release notes in `UNRELEASED.md` and move them into `CHANGELOG.md` only when publishing a release.
- Select affected verification jobs before allocating CI runners. Keep full coverage when CI cannot verify which jobs are affected.
- Select Cars and Tracks Playwright projects from feature dependencies and shared runtime inputs. Home and Experiments UI changes skip both; recorder-only changes skip Cars.
- Skip the seeded import and recording Playwright project on Cars-only changes without skipping the Le Mans Ultimate cars journey.
- Run compiled seeded Playwright projects on the trusted IPv4 loopback origin so Analyse can check ChatGPT subscription availability without credentials.
- Skip PR replay benchmarks before allocating a benchmark runner when no benchmark inputs changed.
- Keep F1 2025 track-guide coverage checks scoped to F1 25 entries as F1 2026 identities join the catalog.
- Verify seeded Playwright flows against the trusted local origin and stabilize replay and capture export checks.

## v0.23.0 - 2026-11-22

### Features

- Choose DeepSeek for analysis, chat, auto-tune and driver profiles with its own API key. The model picker reads the models available to that key instead of using a fixed list, preselects `deepseek-flash`, keeps tool calls working, and only offers image attachments on models that accept them.
- Set the OpenAI reasoning level independently in AI Analysis and AI Chat using the same searchable picker as model selection. A star marks Medium as recommended. Supported levels vary by model.

### Fixes
- Show the correct gear in the Portable Combo dashboard for Automobilista 2.
- Preserve Automobilista 2 parser state when splitting recorded sessions into laps, allowing seeded sessions to migrate and replay correctly.
- Run lap analysis and AI chat with OpenAI models that use function tools and reasoning together.
- OpenAI model pickers in Settings list only GPT-6 and newer text models.

### Internal
- Allow CI replay WebGPU tests to use software adapters; hardware coverage is not guaranteed.
- Require an explicitly configured model for AI evaluation runs.
- Keep ongoing release notes in `UNRELEASED.md` and move them into `CHANGELOG.md` only when publishing a release.
- Run RaceIQ in the native macOS app with existing lap data and saved network access; control login startup and whether closing the window quits the app.
- Prepare per-lap seed fixtures before starting the release baseline in the upgrade smoke test.

## v0.22.0 - 2026-11-08

### Features
- Choose DeepSeek for analysis, chat, auto-tune and driver profiles with its own API key. The model picker reads the models available to that key instead of using a fixed list, preselects `deepseek-flash`, keeps tool calls working, and only offers image attachments on models that accept them.

### Fixes
- Use Anthropic's native API for Claude requests, including structured analysis and tool calls.
- Preserve Automobilista 2 parser state when splitting recorded sessions into laps, allowing seeded sessions to migrate and replay correctly.
- Keep Replay and Compare → Spectate zoom transitions moving to their intended endpoint when playback is paused.
- Keep Replay and Compare → Spectate panels in the correct mobile state when the viewport changes during loading.

### Internal
- Verify affected Turbo task selection against full selection when CI history is shallow.

### Internal
- Require an explicitly configured model for AI evaluation runs.

## v0.21.1 - 2026-11-03

### Features

### Fixes
- Restore the recording-frequency control in Settings → Recording.
- Restore iRacing and Automobilista 2 in the Windows app sidebar.

### Internal

## v0.21.0 - 2026-11-03

### Features
- Drag and drop recordings into the session import dialog, including matching DuckDB WAL sidecars, while retaining the file picker.
- Restore iRacing Live sidebar access with a dedicated dashboard for driving inputs, timing, fuel, vehicle motion, suspension travel, and temperatures; hide stale readings when telemetry stops.
- Add an overall clean-driving score to the iRacing Latest Session card, based on valid timed laps and excluding pit laps.
- Review observed personal incident-point increases, sampled off-track spans, and recorded clean-lap streaks in saved iRacing sessions, with event links and replay timeline markers limited to recorded lap evidence.
- Keep iRacing replay incident markers alongside the shared replay visualization and telemetry panels.
- Render iRacing comparison laps in Focus View, Spectate and circuit overviews from recorded GPS; project live lap progress onto official track geometry when GPS is unavailable, using replay's map handedness, forward car headings, and official turn labels without treating projected positions as measured racing lines.
- Choose Claude (Anthropic) as an AI provider for analysis, chat, auto-tune and driver profiles with its own API key. The model picker lists the Claude models available to that key, tags Claude Haiku 5.5 as Recommended, and preselects it when you switch to Claude.
- Add iRacing support.
- Add AMS2 support.
- Group LMU state of charge, virtual energy and regenerative power in a separate table below the main Replay and Compare → Spectate metrics.
- Show separate LMU player energy, engine, electric motor, steering feedback, weather and race-control readings in live telemetry when provided by the game.
- Show read-only LMU setup, forecast and condition snapshots with source age and availability, without waiting for network requests before displaying live telemetry.
- Show LMU traction-control and ABS settings and activation, traction-control cut level, motor map, battery state of charge, virtual energy and signed regen power in Replay's existing Data panel instead of a separate Player telemetry section; show brake migration beside brake bias in Dynamics.
- Load LMU laps faster in Replay and Compare → Spectate while preserving every recorded sample, setup snapshot, and condition observation.
- Automatically check existing recordings for non-pace laps after upgrades, with progress, source limitations, and retry controls in Settings → Updates.
- Show lap classifications separately from validity in expanded session lap tables.
- Simplify session timelines into compact circles with single-word event labels, starting positions, and arrows showing the new position.
- Provide a Linux x86_64 AppImage for Ubuntu 22.04 and newer, with AppImageUpdate-compatible GitHub release deltas.
- Smooth iRacing lap replay by interpolating the track marker and timeline cursor between recorded telemetry frames.

### Fixes
- Keep replay navigation URLs free of false invalid-opponent flags and retain typed routing from iRacing incident events.
- Preserve outlap invalidity and reason when track-limit checks run on AC Evo recordings.
- Keep iRacing car category filtering reachable through its searchable category selector; use a wider mobile circuit overview and keyboard-seekable markers.
- Announce failed comparison loads through an accessible alert.
- Keep Replay and Compare → Spectate circuit overviews clear of mobile input dashboards and camera/focus controls.
- Restore resized Replay and Spectate panel widths when reopening the same panels, while preserving compact defaults for different panel combinations.
- Keep dashboard summaries available when historical recordings cannot be decoded.
- Hide iRacing tire temperatures and pressure in live and replay telemetry views instead of presenting pit-only snapshots or cold setup pressure as live readings.
- Keep tire silhouettes visible in 2D layouts when temperature telemetry is unavailable, without inventing temperature readings.
- Restore iRacing track edges and 3D track placement for official maps that use symbol-based start/finish markers.
- Remove automatic 3D track centerlines and control the recorded purple trajectory with the Racing line toggle independently of track edges.
- Open iRacing IBT preview and confirmation directly from the session import dialog, preserve the selected ownership, and describe original-file storage accurately.
- Preserve original iRacing IBT recordings through import, replay, and reprocessing without generating BIN captures; seed Navarra through the same production import workflow instead of a downsampled, preconverted fixture.
- Restore iRacing replay's shared 2D/3D visualization and data panels; remove the game-specific replay data panel.
- Detect replay timeline and chart gaps relative to the recording cadence, so regular sparse samples are not painted as missing telemetry.
- Replace the iRacing session review's end-of-lap tire section with the incident report below detected telemetry issues.
- Preserve session lap-selection drafts while choosing the primary lap.
- Prevent live recording startup from failing on Windows, leaving empty capture manifests and recorded laps without replay telemetry.
- Restore recording-layout migration and interrupted-recording recovery on Windows by avoiding unsupported directory synchronization and serializing migration journal reads and replacement.
- Persist the iRacing automatic IBT capture opt-in and restore capture after backend restart.
- Keep iRacing telemetry flowing when native lap timing stalls; mark unresolved lap data incomplete instead of stopping capture.
- Replace iRacing comparison-map yaw ticks with lap-colored travel-direction chevrons and align follow view to the plotted path; retain plain dots when nearby positions cannot establish direction.
- Preserve iRacing automatic capture and import original IBT recordings from exported or mixed-format ZIP archives.
- On iRacing replay and Compare, preserve exact sought car positions and show measured GPS paths without track calibration.
- On iRacing session review, show incident reports even when no valid laps are available.

- Capture LMU opponents by default in a separate removable companion recording; opt out for the next live session, preview and explicitly compare an exact recorded opponent through session, driver, and lap filters with car details and without coverage or telemetry status labels, switch Driver to Me to browse every player lap in the session, export its full interval, or irreversibly remove session-wide opponent data while preserving player telemetry. Compare partial opponent laps even when scoring updates lag behind the player's lap boundary. Keep stale, removed, missing and unrecorded references distinct.
- Expand an LMU session on the Sessions page to see recorded opponents immediately, without choosing a player lap, as collapsible driver rows showing their fastest recorded lap and its sector splits. Sort recorded opponents by fastest valid best lap by default. Browse opponents in a scrollable child table that stays within the session table, with lap warnings behind compact info indicators. Expand a driver to replay or compare an exact recorded lap without duplicating recordings, keeping opponent laps together across player recording splits. Opponent Replay fills the available workspace. Keep opponent cars and paths on the flat track plane without changing recorded elevation.
- Use black backgrounds for recorded opponent tables and expanded opponent lap rows on the Sessions page.
- Hide Car layout and Data panels, including the tire-panel shortcut, when replaying an LMU opponent lap. Player replay and comparison panels remain unchanged.
- Include the complete LMU multiplayer recording in demo seeds as sub-100 MB gzip parts, stream native input without buffering the whole capture, and retain separate player and opponent recordings.
- Show animated suspension springs and chassis movement in Replay and Compare → Spectate; use the lap's observed travel range when no game range is specified, while preserving native normalized readings.
- Show clickable circuit-overview sector markers on desktop only while hovering or using keyboard focus; keep them visible on touch screens.
- Use dashed track edges in Replay and Compare → Spectate to provide fixed-distance speed cues.
- Show plain TC and ABS indicators in the Replay and Compare → Spectate center dashboard only when native activation telemetry was recorded, lighting them green during activation and keeping inactive or temporarily unavailable readings neutral.
- Show color-coded per-wheel traction status in the center dashboard for single-lap Replay and Compare → Spectate, with separate A/B readings and unavailable telemetry marked clearly.
- Keep Sessions actions in a bottom-center floating bar with a selection count and Deselect all. Keep Compare visible and enable it only for two compatible laps; filter comparison laps by Mine, Others, or All inside the lap-picker dropdown.
- Compare laps in Spectate with synchronized 3D replay, configurable cameras and overlays, live A/B instruments, sector deltas, and telemetry, car, AI, Focus View, and lap-statistics panels.

- Inspect recorded telemetry in Compare → Spectate with a Data panel and switch between lap A and B without showing both panels at once.
- Bring Compare → Spectate's scene, playback, telemetry and Insights to single-lap Replay, with saved 3D settings, grouped wheel graphs, stable ERS bands, chassis/tire-info rendering and independently resizable, horizontally scrollable panels.
- Restore the single-lap Replay segment-time list in a collapsible Segments panel, with active-segment highlighting and a saved open state.
- Use Replay on phones with a compact horizontal dashboard, larger touch controls, an opaque circuit overview you can close, and one panel at a time beneath the playback tabs. Read colored sector labels closer to the timeline on phones and desktops, and scroll track and lap pickers out of view while keeping navigation visible.
- Manage Replay AI analysis from its tab without a duplicate panel header.
- Open desktop Replay and Spectate panels within half the workspace, then drag them wider—including a single panel—to give charts more room. Resize each panel without shrinking its neighbors.
- Drag Replay and Spectate tabs to reorder them, or use Alt+Left/Right; keep the saved tab order when reopening the page.
- Choose a 50–100 Hz recording frequency for ACC, AC Evo, iRacing, or LMU during setup or in Settings → Recording. Live UDP recording is unchanged.
- Downsample saved recordings manually or with an opt-in age policy in Settings → Recording; measure the first 1,000 frame timestamps per stream and skip recordings already at or below the target. Track progress and retry failed files. Favorites and MoTeC imports stay unchanged.
- Split recordings into individual, lossless per-lap `.bin` files so lap 60 loads as fast as lap 1, and recover interrupted publication when validated recording metadata is available.
- Automatically check existing recordings for non-pace laps after upgrades, with progress, source limitations, and retry controls in Settings → Updates.
- Show lap classifications separately from validity in expanded session lap tables.
- Simplify session timelines into compact circles with single-word event labels, starting positions, and arrows showing the new position.
- Provide a Linux x86_64 AppImage for Ubuntu 22.04 and newer, with AppImageUpdate-compatible GitHub release deltas.

### Fixes
- Restore the LMU opponent-recording preference in Settings → Recording → Opponent data.
- Let failed MoTeC imports roll back without waiting for an unrelated LMU opponent-index storage reservation.
- Report LMU opponent-index publication errors as failed preparation instead of silently yielding.
- Keep recording and LMU opponent indexing available in Windows release installations.
- Restore recorded-opponent driver and lap selections after reloading comparisons while the opponent catalog loads.
- Keep selected LMU lap exports within the chosen recording window, preserve opponent frame order, and avoid duplicate samples.
- Preserve recorded opponent position samples around missing distance observations without interpolating across gaps.
- Keep completed player laps importable after removing LMU opponent data.
- Show a warning when opponent recording stops while player recording continues.
- Add immediate lap selection to opponent replay, with saved LMU sessions listed newest first using readable date, track and car labels. Keep unavailable sessions selectable so another session can be opened.
- Locate partial LMU opponent segments using authoritative circuit distance, interpolate only covered timing boundaries, and draw available circuit-overview geometry without bridging recording gaps.
- Reduce LMU opponent comparison loading and memory use by sharing a bounded, short-lived session index, reusing validated source contexts, and avoiding export-only raw frame retention.
- Publish player lap chunks and replay references when importing LMU recordings with retained opponents.
- Keep LMU recorder acquisition generations within their actual simulator session instead of creating duplicate practice sessions.
- Keep LMU diagnostic recording running through temporary disk backpressure instead of silently stopping when its writer queue fills.
- Finalize diagnostic dumps before exiting on Ctrl+C, and report the absolute saved LMU recording path and frame count.
- Correct the LMU steering indicator direction in the Replay and Compare → Spectate center dashboard without changing recorded steering values.
- Center Le Mans Ultimate track outlines within catalogue cards.
- On Replay and Compare → Spectate, show dashed estimated opponent race lines across short recorded telemetry gaps while keeping longer gaps disconnected. Ignore sparse capture-sequence cadence when determining discontinuities, while keeping genuine scoring-counter gaps and resets disconnected.
- Classify full LMU opponent laps from native track length and observed distance boundaries despite capture-sequence gaps, while preserving missing source samples and keeping counter-only short transitions partial.
- Distinguish native fractional LMU brake and clutch inputs from normalized control readings in the telemetry catalog.
- Keep unchanged LMU supplemental snapshots available while successful polling continues, without resetting their original observation ages.
- Render LMU developer telemetry snapshots without crashing on precision-preserved observation sequences.
- Preserve LMU player snapshots, availability states and original observation times through recording, lap export, import and replay.
- Keep LMU selected-lap exports compact enough to import again, including supplemental snapshots at the recording frame-size limit.
- Show unrecorded LMU import channels as unavailable instead of artificial zero or false readings, while preserving recorded zeros.
- Import completed LMU laps even when the first lap-number event arrives after other telemetry.
- Use native scoring update ages for LMU weather and race-control readings without changing historical snapshot ages.
- Clear frozen or disconnected LMU player data even when the system clock moves backward.
- Keep LMU snapshots responsive when the local telemetry service returns oversized, rejected, or malformed condition responses.
- Mark LMU's pit-started opening lap incomplete instead of treating it as a valid in-lap.
- Use LMU game-world coordinates directly for track geometry, preserving edge-hugging and off-track positions.
- Avoid track-geometry lookups for unresolved LMU display names.
- Skip LMU outline requests when stored track names do not identify one layout.
- Announce missing position data in single-lap Replay as an alert and offer Retry.
- Finish pending recording finalization with the original error when a writer fails after overload.
- Keep dismissed historical lap-classification notices hidden after unrelated session updates, reopening them only for new work or changed results.
- Model competitor positions as indexed structured values so live resolver returns and validates all competitors in source order.
- Restore complete seeded capture bundles and private capture references for Playwright, skip unsupported Windows directory fsync, and validate portable opponent-index block paths on Windows.
- Keep Kunos pit-cycle classification independent of recording validity while preserving native track-limit and telemetry-quality failures in live capture and replay.
- Cancel queued recording layout migration during shutdown and recheck recording activity under the maintenance lock.
- Distinguish comparison lap choices with their stable lap IDs when recorded lap numbers and times match across sessions.
- Preserve the exact recorded packet when seeking Replay through frames with identical timestamps.
- Release comparison position lock when seeking an exact coalesced frame without a registered distance, rather than borrowing another frame's distance.
- Keep the mobile circuit overview within its available width. Open new desktop panel combinations within half the workspace while preserving saved widths when reopening the same panels.
- Restore the source session, expanded opponent, and table scroll position when returning from opponent Replay to Sessions.
- Keep recorded sessions selectable when all opponent laps lack comparable data, and show pending recording processing instead of an empty comparison selection.
- Restore Spa track edges for AC Evo recordings that identify the circuit as “Circuit de Spa Francorchamps”, while preserving recorded track IDs and layout matching.
- Open Session Analyse even when every recorded lap is invalid or non-pace, while preserving validity flags, keeping default review limited to pace-eligible laps, and allowing explicit inspection of other laps.
- Split converted recordings that contain only full checkpoints instead of repeatedly rejecting them as unsupported legacy captures.
- Get answers from current Claude models, which rejected every request with "`temperature` is deprecated for this model".
- Stop AI settings from freezing on Windows while saved API keys and the launch-on-login setting are checked, and show Claude models immediately instead of waiting for the model list.
- Load the model list and run AI features when the OpenAI-compatible base URL is Anthropic's `https://api.anthropic.com/v1`, which previously failed with "x-api-key header is required".
- Send the saved OpenAI-compatible API key from the setup engineer and driver coach instead of a placeholder key.
- Keep API keys saved in Settings while a Linux or WSL development server runs instead of silently discarding them; installed builds are unchanged.
- Keep the historical lap-classification notice limited to its original sessions, allow dismissal while work continues, and distinguish summary updates from pending lap processing.
- Place inner and outer surface-temperature bands on the correct sides of the 3D wheels in Replay and Compare → Spectate.
- Reclaim all telemetry chunks when deleting direct recordings, matching the cleanup preview while protecting shared recordings.
- Enable Replay and Compare in Live Recorded Laps and track lap tables when capture publication completes, without bypassing LMU opponent processing.
- Recover Replay and Compare scenes automatically when position telemetry becomes available after loading.
- Show positive tire-wear rates during degradation and reset them after tire replacement in Replay and Compare.
- Keep wheel animation speed consistent across display refresh rates and playback frame-rate limits.
- Restore bookmarked map positions when returning to cached comparisons.
- Direct Linux installations to release downloads instead of offering the Windows-only installer.
- Preserve Replay and Spectate panel widths when panels are toggled, and keep the mobile circuit overview clear of driver inputs and focus controls.
- Keep Spectate selected when switching comparison views with the keyboard.
- On the Compare page, opening a lap-only link to queued laps now shows their processing status.
- Hide replay telemetry categories without recorded values while retaining valid zero readings.
- Reuse published session-duration summaries in Sessions listings instead of rescanning recordings.
- Keep car trajectories and fallback circuit outlines solid in Replay and Compare; reserve dashed styling for track edges.
- Keep game detection and live connection status updating when another application owns the UDP telemetry port.
- Restore the global Live link in the main app sidebar, including the home dashboard and game pages.
- Show active TC and ABS readings in green in Replay's Data panel, while keeping inactive and unavailable readings neutral.
- Use reported traction-control activity in Replay and lap insights when the game's telemetry provides it; infer activation only when that channel is unavailable.
- Hide Y-axis labels on telemetry charts while keeping chart legends and data visible.
- Keep recording splitting and background processing available when the UDP telemetry port is already in use.
- Report inconclusive historical lap classification as limited without requesting attention, and correct earlier results.
- Select and deselect child laps with the Sessions table header checkbox, preserving selections on other pages and ownership tabs.
- Stop recording curb maps and using detected curbs to recalibrate track boundaries; preserve telemetry-based curb detection.
- Keep Spectate racing lines visible when zooming out to the full circuit.
- Keep litre-based fuel percentages unavailable when tank capacity is missing instead of interpreting low fuel volumes as fractions.
- Open the dashboard in your default browser when launching RaceIQ from the optional desktop shortcut or Start menu, even when the server was stopped.
- Preserve incomplete-lap eligibility and LMU first-outlap classification across ordinal detector transitions.
- Keep recording splitting and the dashboard running when another application already uses the live telemetry UDP port.
- Keep Windows recording publication working when directory metadata flushing is unsupported, while retaining file-content flushing and reporting other I/O failures.
- Keep session Overview maps complete when an unfinished lap follows completed invalid laps.
- Keep session Overview maps compact on wide screens and fit the driven lap line without hidden track edges shrinking it.
- Keep game links visible on Live pages.
- Keep first-run setup responsive by omitting the optional telemetry demo.
- Label the community setup copy action “Clone” in the setup browser.
- Leave MoTeC imports unchanged during historical lap-classification upgrades.
- Retry updated native recordings instead of retaining an obsolete classification failure.
- Keep next-lap yellow flags from changing the completed lap's pace classification.
- Show an empty analysis state when a session has no eligible pace laps; explicitly selected non-pace laps remain available.
- Preserve valid standing-start laps without weakening distance or timing checks.
- Correct F1 25 race, time-trial, and sprint-qualifying session types, and recover mislabeled session metadata from existing recordings during result reprocessing.
- Classify F1 sprint-shootout sessions as qualifying on dashboards.
- Complete lap-classification upgrades when recordings contain known incomplete laps.
- Distinguish qualifying grid position from lap session type: show Qualified with its position in timelines and a separate session-type column beside lap classifications.
- Show in-laps as Pit nodes in session timelines, retaining recorded pit-stop details without duplicate nodes.
- Show known incomplete laps as Incomplete instead of Unclassified in session lap tables.
- Recognize normal pace laps in supported games and reassess existing recordings automatically.
- Classify ACC teleports to the pits as Reset rather than ordinary in-laps in both live capture and imported recordings, and exclude them from pace statistics.
- Keep valid pit-cycle laps valid while excluding non-pace laps from live lap and sector bests.
- Preserve F1 race-start evidence when loading individual recorded laps.
- Preserve telemetry-detected out-laps when linked pit-event inference marks the same lap as an in-lap.
- Recognize AC Evo pace laps using the game's native session type.
- Keep historical lap classification current after recordings are moved or deleted.
- Keep track statistics usable when a Race or Quali filter has no pace laps.
- Refresh track lap classifications after background processing and reconnects.
- Prevent recording maintenance panels from overlapping.
- Coordinate dashboard refresh with recording imports and session deletion without blocking read-only requests.
- Start dashboard processing only after consented recording organization and successful historical, identity, and race-result repairs; wait for active writes and lap-classification work during shutdown.
- Allow repeated recording downsampling without exceeding filesystem filename limits.
- Preserve position, speed, and other lap-start and lap-end telemetry when downsampling F1 recordings.
- Downsample recordings in the current format and recordings previously split by lap so replay uses the smaller capture.
- Keep the selected downsampling rate across recording segments and retain the original finish-line sample.
- Refresh already-loaded Analyse charts after downsampling.
- Show busy-storage conflicts when selecting Compress instead of failing silently.
- Keep dashboard recording facts available after downsampling, even if final cleanup fails.
- Keep existing recordings playable after accepting the split-recording prompt in compiled builds.
- Restore migration of existing recordings into organized folders on Windows.
- Restore dashboard, driver-profile, and Analyse pages when opening the app.
- Block screenshots for chat models without verified image support and keep text conversations usable.
- Hide the entire Tires section on iRacing live dashboards without changing recorded-lap analysis or other games.
- Show fresh iRacing SDK telemetry even when UDP status is unavailable; hide readings after frames stop.
- Orient the iRacing replay map marker along the plotted lap path instead of simulator-frame yaw.
- Hide iRacing 3D track, racing-line, tire-trail, and input overlays because live telemetry does not provide world-position samples.
- Correct iRacing clutch pedal direction so released reads 0% and fully pressed reads 100% in live telemetry and replay.
- Complete first-run sparse recording migration in packaged builds, including Windows.
- Complete first-run sparse recording migration in compiled builds instead of failing.


### Internal
- Fail AppImage releases when packaged smoke checks fail, and run full manual CI gates when no meaningful change range exists.
- Run responsive screenshot comparisons with a baseline-compatible harness and report failed baseline captures as unavailable evidence.
- Route AMS2 diagnostic dumps through the shared safe launcher and accept native absolute executable paths in the compiled-browser harness.
- Skip full replay interpolation on animation callbacks discarded by the frame-rate cap.
- Upgrade Bun and its type definitions to 1.4.4 across local tooling, containers, and CI; run full Turbo test suites outside pull requests.
- Keep isolated opponent browser tests on their assigned UDP port and wait for Windows database handles to close during cleanup.
- Preserve Windows directory-sync path errors when validating recording publication directories.
- Target comparison lap pickers explicitly in browser checks and wait for rendered frames in the native camera zoom check.
- Keep diagnostic dump runs in one BIN per selected source, retain raw Forza/F1 datagrams, stream live telemetry over WebSocket for every game, and bypass telemetry-driven session/database processing and background recording maintenance. Omit unused native source-event transport from standalone recording writers.
- Extract Sessions and Session Analyse into feature-owned UI, server, contract, and test workspaces while preserving existing navigation and analysis behavior.
- Move Sessions and Session Review into their own package.
- Update the dependency lockfile for Bun 1.4.4 so the Bench compare workflow can use frozen installs.
- Cover Replay extraction invariants with regressions for bounded track ribbons, seek-aware tire labels, cold frame capture, keyboard frame stepping, position-only segment timings and native AC Evo TC evidence.
- Ignore terminal color codes when waiting for compiler startup in the Paraglide lifecycle CI test.
- Generate Paraglide declarations with the installed native TypeScript compiler and stop abandoned translation watchers from consuming CPU after development exits.
- Use Ubuntu instead of macOS for CI runners and cap Mars memory requests at 6 GB.
- Invalidate cached frontend builds when source changes in dependent workspaces.
- Extract tracks and cars catalogues into feature-owned UI, server, contract, and E2E workspaces with enforced browser boundaries, inherited Turbo impact inputs, and isolated compiled-app browser tasks.
- Run native Spectate camera and transition checks with full Chromium and a required hardware WebGPU adapter in a dedicated lane, retaining CPU-compatible coverage separately.
- Verify LMU recorded pit-cycle classifications independently of lap validity, preserving telemetry-quality failures and incomplete tails.
- Synchronize zoom-reversal checks with rendered transition frames and wait for concurrent SQLite writers during migration fixture setup.
- Keep sparse-capture fixtures schema-valid and verify failed classification recordings without waiting for dashboard work blocked by startup repair prerequisites.
- Rename the shared LMU decoded-frame contract to `LMUSourceFrame` and remove an unused legacy version constant without changing recording compatibility.
- Define startup repair stages in a keyed registry with an explicit order; reject unknown, duplicate, or omitted stages before repairs run.
- Run browser and responsive verification against production builds with all release-gated features enabled, including the historical classification upgrade fixture.
- Align recording and browser E2E coverage with independent lap classification, pace-only review, current setup-source labels, and recording-organization consent controls.
- Stabilize recording and browser E2E checks with bounded fixture reads, metadata-only experiment setup, browser-side playback pausing, and seeded demo capture using the correct Playwright configuration.
- Reuse generic lap-bundle construction and separate capture-file accounting from `@raceiq/capture-splitting`; keep downsampling orchestration, database publication, and game adapters in the server.
- Isolate streaming downsampling and its regression suite in `@raceiq/capture-downsampling`, depending on public capture-format codecs without importing backend policy or lap splitting.
- Verify onboarding migration recovery through Storage re-entry with deterministic cache expiry, without relying on a hidden no-work Refresh control.
- Manage recording maintenance with Effect, ordered downsampling and deletion, and awaited shutdown.
- Preserve recording-frequency settings and migration history when upgrading earlier feature builds alongside the AC Evo Tourist-layout reconciliation.
- Use the configured HTTP port for AppImage release smoke checks so healthy startup does not block release creation.
- Build compiled Playwright servers on each runner so Linux E2E shards use matching binary architectures.
- Collect replay allocations sooner on memory-limited CI runners.
- Avoid `bun run test` port collisions with running services by selecting available ports for Playwright server sets when overrides are unset, while honoring explicit `PW_*_PORT` values and preserving isolated test databases.
- Reuse one prepared Playwright database snapshot across seeded server sets to avoid duplicate fixture imports.
- Update live iRacing browser checks to expect the Tires section to be absent in Driver and Pit Crew views.
- Run locale generation before frontend contract typechecking so clean CI workspaces resolve Paraglide modules.
- Compare archived PR-head and base screenshots in the final comment workflow to generate UI diff images.
- Shorten visual and Playwright job labels while preserving parallel workflow branches.
- Report signal termination and progress in screenshot database seeding failures.
- Remove duplicate sector-time columns when resuming database migrations from partial progress.
- Keep shared seeded E2E data free of pending split jobs; the dedicated migration test covers startup consent.

## v0.20.0 - 2026-10-15

### Breaking
- Legacy full-frame RaceIQ captures are no longer supported for import and replay. Ensure any remaining legacy recordings are migrated when prompted before updating.

### Features
- Connect to iRacing on Windows to automatically save completed native .ibt recordings while leaving original files untouched.
- Replay recorded iRacing .ibt driving lines and elevation, with the official map retained as an approximate reference and map-based placement for recordings without GPS data.
- New desktop and self-hosted installs restrict dashboard access to this computer until you select additional network interfaces.
- Password-protected dashboards use a login screen and browser sessions; API clients must sign in and send the session cookie and a CSRF token for writes.
- Use string car and track IDs across imports and integrations instead of ordinal fields. Existing sessions and setup links migrate automatically; downgrading requires restoring a pre-upgrade database backup.

- Open the dashboard on another LAN device using a copied link or QR code in Access & security settings.
- Choose dashboard password protection during setup or in Access & security settings, sign in across devices, and recover a forgotten password from the terminal.
- Select dashboard network interfaces and browser domains in Access & security settings without changing UDP telemetry reception.
- Disable dashboard password protection from the terminal with an explicit exposure confirmation, without changing network access or recordings.
- Add OBS streaming overlays in the Portable page for live driving, timing, standings, nearby race order, car damage (F1 25, ACC, AC Evo), brake/throttle inputs, and distance driven, with sample previews when telemetry is unavailable and copyable metric or imperial browser-source URLs.
- Allow a saved hostname, including a Tailscale FQDN, for remote HUD links and QR codes.
- Refresh the dashboard with cleaner session and favourite widgets, clean-rate and podium trends, and seven days of activity by default.
- Retrieve automated lap insights on demand in Analyse chat before diagnosis and improvement advice, with visible tool activity and clear distinctions between missing data and no detected findings.
- Export complete chat history as JSON for developer debugging, including retained chat generations, stored thinking, tool calls and results, and system prompts.
- Optionally protect dashboard access with a password and configure trusted browser origins independently, while keeping existing local and remote access working without new settings.
- Reduce F1 race-result processing time from 4,851 ms to 567 ms (88.3% less time) in a matched benchmark; this does not measure end-to-end recording performance.
- Choose a recording folder, safely relocate existing recordings, and optionally migrate recordings into per-game `own` and `others` folders.

### Fixes
- Close reference track outlines without joining the ends of recorded driving traces.
- Keep converted recordings from older releases readable after updating, including checkpoint-only F1, iRacing, and LMU captures.
- Stop reopening the recording-organization success dialog after reload when no recordings need migration.
- Show the track layout after the track name with a hyphen and remove the track-detail header subtitle.
- Hide the track-detail Debug tab in production builds.
- Clarify setup browser labels with “Save to my setups” and the “Mine” filter.
- Adapt dashboard activity to the selected period: daily duration for Today, daily bars for This Week, weekday-column calendars for This Month, and monthly totals for This Year; fill the available panel width.
- Show monthly Clean laps trend points for This Year while preserving cumulative clean rates.
- Keep dashboard period controls visible while scrolling.
- Reduce excess space above the dashboard period controls.
- Restore the visible down arrow and solid background on the AI chat scroll-to-bottom button.
- Restore migration of existing recordings into organized folders on Windows.
- Keep experiment lap counts and review analysis tied to the selected test when importing historical laps or returning to an older setup, and preserve test membership during live updates.
- Keep lap-chat follow-ups grounded in the selected lap and its latest analysis, use fresh telemetry for requested corner measurements, and preserve earlier driver notes without asking for internal lap identifiers.
- Exclude running-start fragments from recorded lap replay and keep corner measurements and highlights aligned with the timed lap.
- Restore dashboard, driver-profile, and Analyse pages when opening the app.
- Restrict AI setup recommendations to available adjustments and legal values for the associated car and setup without dropping legal front-wing recommendations; suppress unchanged settings.
- Show setup values from the lap's linked setup and preserve bump values in older saved AC Evo setups while keeping separate left/right Slow bump settings.
- Block screenshots for chat models without verified image support and keep text conversations usable.
- Remove failed screenshot messages without losing unrelated conversation or saved lap analysis.
- Keep experiment AI chat tied to the selected version and its own laps; ask drivers to refresh when the version changes during a reply.
- Create multiple confirmed setup alternatives in the same experiment chat reply without incorrectly asking drivers to refresh.
- Preserve the selected experiment branch when undoing an unrelated branch deletion or partial restoration.
- Prevent simultaneous saves of new setups from overwriting existing files.
- Preserve saved lap analysis when clearing chat history.
- Respect development onboarding overrides when deciding whether to show the setup wizard.
- Remove saved network interfaces that are no longer available and replace them without losing other selections.
- Allow development LAN dashboard origins on preserved all-interface listeners when browser-origin whitelisting is enabled.
- Open Windows tray dashboard and update links on an active selected address when localhost is disabled.
- Start a development dashboard against an explicit backend proxy target without requiring a local database.
- Retry dashboard initialization after an authorization-status failure instead of showing a blank page.
- Make browser-origin whitelisting opt-in and explain how to allow external HUD hostnames when it is enabled.
- Restore portable dashboard interface selection with interface names and IP addresses, and open access settings when the selected interface is not listening. Generate HUD links and QR codes only for active dashboard addresses and ports.
- Preserve the original welcome and setup wizard, configure dashboard access within it, and show sign-in only after password protection is configured.
- Match protected-dashboard sign-in screen to RaceIQ's dark telemetry workspace styling.
- Refuse to reopen dashboard setup when a previously configured database is lost or replaced.
- Use the development dashboard port for localhost, LAN, and Tailscale links in settings.
- Label the confirmation to disable dashboard password protection as “Confirm settings”.
- Keep localhost dashboard access working after adding browser domains to an existing all-interface configuration.
- Use tabs to switch password protection options and keep Access & security forms compact within the dialog.
- Keep the access setup Next button in the wizard footer alongside Back.
- Show concise, translated password-length guidance inline with the field label and remove the redundant exposure acknowledgement toggle; warn that unprotected dashboard visitors can edit data and settings and use configured AI chat.
- Restrict development dashboard access to selected network interfaces.
- Keep live telemetry connected when opening the development dashboard through a LAN link.
- Open the dashboard instead of a backend status page when using a shared link during development.
- Restore track edges in AC Evo Tourist replay, including the supported approach section, without joining edges across the missing connector.
- Preserve car and track selections in numeric-ID bookmarks and native AC Evo venue/layout URLs.
- Refresh experiment spread and corner results after recorded laps are repaired.
- Initialize setup-folder imports after the car catalog loads and prevent imports without a valid car.
- Keep live Tourist route maps open between finish and start.
- Keep outdated-recording warnings visible until every stale session is repaired.
- Ask for missing or unresolved car and track identities when importing MoTeC ZIPs or opening saved sessions; retain valid selections and preserve original MoTeC content.
- Restore history-lap imports for experiments without selected car or track IDs.
- Persist setup name, author, description, and weakness edits.
- Show saved lap favorites and telemetry availability in lap details.
- Resolve session car and track names for display, search, and sorting.
- Avoid missing-identity lookup errors on Home and live dashboards before a car is known.
- Preserve all four brake temperatures in ACC and AC Evo MoTeC imports.
- Keep bundled AC Evo track geometry and setup-folder metadata after discovery.
- Restore the Any car filter in the AC Evo setup browser.
- Prevent crafted AI credential requests from running commands on macOS.
- Reject unrelated browser origins on dashboard and live telemetry requests while preserving same-origin access through reverse proxies.
- Preserve incomplete-lap eligibility and LMU first-outlap classification across ordinal detector transitions.

- Keep authenticated imports, cleanup, and dashboard chat working after enabling password protection.
- Load LMU track boundaries without long stalls on detailed SVG maps.
- Show unnamed multi-turn sections once in Analyse and track-detail labels.
- Keep AC Evo venue layouts distinct during import, setup selection, and session repair without losing saved notes, favorites, or setup links.
- Replay long Tourist laps without chart crashes or closed-circuit map overlays.
- Show AC Evo source car and layout names immediately after import instead of generated numeric placeholders.
- Automatically reconcile pre-upgrade recordings with updated car, track, and lap detection, including AC Evo Tourist timed attempts; preserve user annotations on matched laps and report captures that cannot be repaired.
- Use suitable local network addresses for remote HUD links and let users choose an address when multiple adapters are available.

### Fixes
- Keep racing, throttle, and braking lines sharp when zooming into the replay map.
- Restore track edges and tyre details in iRacing 3D replays while labeling map-based positions and historical pit readings.

### Internal
- Package organized recording paths in seeded Playwright databases while rejecting unsafe capture paths.
- Verify setup navigation and recording-folder changes without depending on the optional Welcome 3D demo, and avoid startup-maintenance import cycles.
- Document the reusable confirmation-dialog-to-background-progress pattern from sparse recording conversion, including state ownership, recovery, accessibility, and operation precedence.
- Keep seeded Playwright discovery independent of server-only catalog imports, and reset persisted dashboard access between fresh-install wizard attempts with an explicit loopback settings check.
- Recreate the database and dashboard access setup when seeding with `--clean`.
- Wait for dashboard metadata and loading panels to finish before generating the Home marketing screenshot.
- Include the privacy-safe iRacing SessionInfo path manifest in clean checkouts so CI can validate the telemetry catalog.
- Add `bun clean` to remove repository-local development data without targeting custom `DATA_DIR` locations.
- Log legacy fixture conversion to sparse format during database seeding.

- Isolate dashboard-authentication tests in subprocesses so Windows releases database handles before cleanup, and verify password recovery through the command in a separate process.
- Run development-dashboard SQLite assertions in a subprocess so Windows releases native database handles before fixture cleanup.
- Limit live `ps` resource-sampler tests to supported platforms.
- Share the application-owned database connection with dashboard authentication to prevent Linux WAL cleanup from discarding imported sessions during upgrade verification.
- Ban Bun's separate SQLite driver in repository lint and use libSQL for synchronous fixtures and tooling.
- Preserve dashboard credentials and login sessions from earlier feature builds while applying identity and dashboard read-model migrations.
- Limit CI test execution to two concurrent Turbo tasks and one Bun unit-test worker per task to reduce resource pressure on constrained runners.
- Write seed-imported session captures in sparse canonical format.
- Preserve raw-fixture developer playback and live UDP benchmarks; retain segment boundaries and acquisition timestamps during seed conversion.
- Update browser coverage for dashboard periods, session analysis navigation, and persisted onboarding settings without relying on removed headings or recap buttons; enable feature-gated responsive routes in both fresh and seeded test servers.
- Align responsive Analyse waits with replay readiness and keep session-table browser tests scoped to visible rows after expansion.
- Report Paraglide development and production compilation stages, a 10-second elapsed-time heartbeat, and total build duration; preserve validated cache reuse.
- Bound HTTP request/response adapter typing to avoid expanding the full RPC router schema during backend typechecking, preserving existing RPC contracts.
- Support recorder benchmark CPU/RSS sampling on Windows through PowerShell/CIM, and fail subprocess sampling errors instead of hanging tooling tests.
- Add a release-seeded startup upgrade regression that verifies historical Tourist sessions are automatically reprocessed into the correct layout and lap times.
- Remove unused compiled artifact downloads and base production builds from dev-mode dashboard screenshot CI.
- Split current and base dashboard screenshot renders into four CI shards while retaining the complete screenshot inventory.
- Document new-game integration, lossless sparse recording, lap correctness checks, and gzip fixture splitting without Git LFS; align capture and architecture guides with current implementation.
- Avoid per-packet serialization and hashing during race-result reconciliation while retaining raw capture identity and processing provenance.
- Add Bun-only parser/pipeline, retained-heap, import, and recording benchmarks with isolated workloads and explicit measurement scopes.
- Move capture formats and parser contracts into reusable packages; place portable lap engines, policies, and sectors in telemetry-core, with batch orchestration and explicit parser routing in telemetry-processor.
- Expose a complete-payload Bun batch API with caller-supplied capture bytes and explicit segment context/boundary markers.
- Preserve copied benchmark harness compatibility with pre-extraction base checkouts and retain Forza's required backend dependency.
- Preserve lap-quality rejection assertions and caller feature flags in relocated tests; keep portable detector constructors compatible with erasable TypeScript and remove unused host-detector remnants.
- Correct Linux benchmark CPU/RSS sampling and run iRacing parser/import benchmarks independently of production release flags.
- Skip build, test, browser, snapshot, and benchmark PR jobs for automated release version bump branches.
- Declare the frontend contract tests' backend-core dependency so clean CI installs resolve setup-import test modules.
- Add revision-checked SQLite dashboard summaries and indexed UTC projections; expose a bounded, snapshot-consistent dashboard API with explicit pending coverage.
- Add the version-5 SQLite dashboard processor with durable capture readiness, revision-checked publication, resumable backfill, retry state, and ingest-pass capture facts; keep dashboard recap separate from generic analysis.
- Add isolated Bun/SQLite dashboard scale assertion, timing, and recording/backfill contention runners.
- Read timestamped recorder dumps correctly in contention checks, preserve failed-scenario evidence, fix duplicate-lap SQL, and close child input after the final command.
- Maintain revision-safe monthly dashboard entity rollups for older complete months, preserving recent daily detail and exact boundaries; backfill existing summaries without changing source data.
- Separate realistic active-user dashboard benchmarks from archive stress, report actual period membership and SQL Promise timings, and preserve incomplete/failed-scope measurements without weakening budgets.
- Reuse a read-only SQLite connection and cached statements for synchronous dashboard snapshots; measure those queries directly and apply the active-user recorder fixture profile.
- Upgrade the runtime and tooling to Bun 1.4.3.
## v0.19.2 - 2026-10-04

### Features

- See each saved setup's best valid lap and sort setups by lap time.
- Choose a track for ACC and AC Evo setups to see best laps recorded on that circuit.
- Search cars, tracks, and categories in ACC and AC Evo setup forms.
- Use keyboard-accessible controls to switch setup sections and sources.
- Edit setups through structured fields instead of Paste JSON, with a clearly labelled “Save Setup” action.

### Fixes

- Stop opening a browser automatically during development launches; preserve first-run browser opening in installed builds.
- Warn before deleting a setup that is in use, list its linked sessions and laps, and preserve recordings when removing their setup associations.
- Keep Analyse Data vertically scrollable; restore borderless wheel metrics, right-align wheel headings, show the combined balance signal, and label pressure units once per row.
- Label the lap replay selector “Setup” and let users select “No setup” to unlink a saved setup from a lap.
- Hide setup lap times and lap-time sorting until a specific track is selected.
- Keep AC Evo setup editor actions visible while scrolling and remove excess left padding from the editor header.
- Restore AC Evo `.carsetup` imports from Sessions and the setup-file browser, with automatic car selection for uploaded setups that identify their car.
- Match AC Evo setup editing to the experiment setup viewer's tabs, corner cards, units, and ranges; preserve imported per-wheel details and saved edits.
- Keep unavailable per-car adjustments read-only in imported AC Evo setups.
- Refresh saved setup best laps and rankings when recordings or setup associations change.
- Align AC Evo setup inputs regardless of units, use compact controls without native number spinners, fill the available editor width, and arrange wheel sections side by side on desktop and stacked on mobile.
- Use searchable car, track, and category selectors in ACC and AC Evo setup forms.
- Use the application background instead of gray fill for shared text and numeric inputs.
- Keep local OpenAI-compatible lap analysis schema-valid, including required setup symptoms, while retaining tool-assisted analysis.
- Bundle official iRacing track maps for offline display without third-party browser requests.

### Internal
- Separate backend core, capture formats, game implementations, and application composition into workspaces; colocate tests with their owners and isolate frontend contract tests from production dependency cycles.
- Colocate game-specific car images and track SVGs with their owning game packages while preserving public URLs, offline asset delivery, and shared catalog data.
- Run owner-scoped test processes with isolated databases and dependency-aware Turbo caches; select affected ordinary suites on pull requests with full-run fallback when SCM refs are unavailable.
- Scope external test inputs to their consuming owner suites and isolate test-only manifests and application support from production transit hashes.
- Split release, UI, build, catalog, data, and marketing utilities into responsibility-owned workspaces, preserving commands and test classifications while removing control-plane dependencies from runtime consumers.
- Isolate six browser-safe game metadata owners from shared contracts and server parsers; move cross-game catalog composition to its own workspace while preserving offline source and compiled catalog lookup.
- Extract browser-safe lap analysis and telemetry engines into dedicated core workspaces, preserving algorithm outputs, telemetry identities, suite classifications, and the separate Node projector boundary.
- Give dependency-free frontend conversion and lap-time helpers their own unit-test owner without weakening retained cross-layer frontend coverage.
- Isolate each workspace's TypeScript incremental cache and check projects sequentially without weakening the typed RPC contract.
- Include seeded route, import, and six-game capture-conversion projects in the default and compiled browser test gates.
- Serialize default browser test gates globally so capture migration cannot overlap other projects using the shared seeded database.
- Install workspace dependencies before CI changelog validation while retaining package imports.
- Stage checkout-local benchmark imports across the workspace layout migration without substituting current code for the base implementation.
- Retain Mars runner routing for pull-request build, test, browser, snapshot, and benchmark jobs.
- Remove game-file extraction tools and their settings UI.
- Use bundled ACC track SVGs for segment generation, visualization, and runtime centerlines; remove obsolete centerline CSVs and migrate saved segment and sector positions while preserving curated turns.
- Exclude generated JavaScript from client typechecking and emit Paraglide declarations in development so translation imports remain typed.
- Seed and validate the compiled E2E database once per workflow, then restore isolated database and capture copies in seeded shards instead of repeating fixture imports.
- Include LMU recordings and saved Analyse/Compare chat histories in shared Playwright seed artifacts; restore isolated chat-memory databases in each seeded shard.
- Remove redundant development database-seed tests from CI and verify recording imports after database upgrades.
- Prevent setup deletion from refetching usage data for a removed setup.
- Restore query context for setup browser snapshots, fail immediately on Storybook render errors, and show per-test snapshot progress in CI.
- Reduce snapshot memory churn by checking canvas stability inside the browser without PNG serialization and reusing screenshot dimensions during diff generation.
- Reuse validated Paraglide output and exact-key static Storybook builds in snapshot CI, separating compilation from capture while rejecting stale or damaged caches.
- Isolate Storybook cache Git operations from inherited hook variables so tooling tests cannot replace the caller's staging index.
- Install Node.js 22 in the CI test job so Storybook cache tooling tests use the required runtime instead of Bun's Node compatibility shim.
- Reuse compiled Paraglide output from the upstream build artifact in snapshot and compiled E2E jobs, with validated cache or compilation fallback.
- Run compiled E2E gates after build and test without waiting for snapshot comparison.
- Remove Storybook Docs generation and its addon from local previews and snapshot builds.
- Install workspace dependencies before release version computation and finalization, and keep dependency-install helpers free of workspace imports.
- Select telemetry-backed disposable import fixtures and allow long-running developer dump imports to finish in browser gates.

## v0.19.1 - 2026-10-01

### Features

- Add Spanish, Brazilian Portuguese, Japanese, Ukrainian, Dutch, Polish, Finnish, and Russian interfaces.
- Search track, car, language, and other option lists with accessible combobox controls.
- Slightly reduce corner radii through shared Tailwind tokens.
- Use accessible toggle groups for Sessions Mine/Others and Analyse tooltip display.
- Preview segments, sectors, and guide corners on the track map by hovering or focusing their reference rows or cards, highlighting the selected sections and hiding unrelated labels.
- Show session types for ACC and AC Evo in desktop session tables and mobile session cards.
- Expose ACC penalty codes, types, and time in telemetry, and list observed penalties on the race timeline without counting them as pit stops.

### Fixes
- Preserve LMU track map orientation when segment data loads, keeping segment overlays aligned with the initial map.
- Use common circuit definitions and guides for LMU tracks, aligning the map's lap origin with curated segment percentages instead of showing anonymous auto-detected turns.
- Show track facts and guides before slow map geometry loads, keeping reference data visible while the outline is loading.
- Show all 14 Barcelona 2025 turns as separate LMU segments, restoring T6 and T11 and using the correct no-chicane layout and guide.
- Restore missing official turns across ACC, AC Evo, F1 25, and Forza, keeping Barcelona's 14-turn no-chicane and 16-turn chicane layouts distinct.
- Stop showing race finishing, grid, and position-change ranks for practice sessions, including LMU test days; retain raw simulator timing ranks.
- Place qualifying position before Start on the race timeline instead of alongside Finish.
- Keep the New experiment dialog header and footer visible while its form content scrolls.
- Keep the track map full height beside a scrollable circuit reference, place compact stats above sector boundaries, and remove the redundant laps-recorded stat; stack track details on mobile.
- Show ACC track lengths derived from available circuit outlines instead of leaving length blank.
- List sector turns as separate bullet rows and keep Trap notes anchored to the bottom of track guide cards.
- Restore Brands Hatch T7 Dingle Dell as a separate right-hand kink between T6 Westfield Bend and T8 Sheene Curve, including track labels and segment previews.
- Reduce oversized Best, Median, and Worst lap Stats times; keep typography readable at different panel widths and text sizes, and label sector totals as theoretical best and delta.
- Place Replay immediately after the lap number in the track lap table.
- Sort every data column in the track lap table, including car, class, session type, sectors, and notes; keep missing sector times last in either direction.
- Align selected-lap Compare and Delete actions with the lap table in the existing desktop header row without shifting the table; keep actions above lap cards on mobile.
- Apply the Laps car filter to the Community Leaderboard, matching car names despite display punctuation differences.
- Place the Laps label and filters before the Stats and Community Leaderboard tabs in a shared desktop header, keeping the reference panel left and lap list right.
- Use available workspace height across track detail tabs, keep overflowing content scrollable on desktop and mobile, and keep community leaderboard headers visible while scrolling.
- Replace the track map in Laps with full-height Stats and Community Leaderboard tabs beside the lap list, align table headers, remove redundant leaderboard labels, and use the same Replay action as Sessions.
- Remove duplicate borders around Sector Ledger and Segment Ledger tables in session Analyse.
- Show a pointer cursor across clickable recent session rows on Home, including track buttons.
- Show pointer cursors on enabled shared buttons and toggles, including toggle groups, while disabled controls retain default cursors.
- Choose visible games with labelled, keyboard-accessible switches in a grouped settings list.
- Use shared inputs with transparent backgrounds and cyan focus borders for searches, including searchable selectors.
- Keep input borders at 1px when focused, matching table borders; use cyan focus borders across shared controls instead of gray or purple.
- Give segmented toggle groups a black background that stays black on hover, with a thin cyan border and cyan text on the selected option.
- Keep the Sessions Favorites label neutral when enabled, while retaining the highlighted star.
- Blend expanded session lap tables into their parent with transparent backgrounds and headers, without an upper divider or separate table frame on desktop and mobile.
- Place lap favorite and replay actions together after the lap number, keep checkbox columns compact, and group right-aligned sectors beside lap time while Notes uses available width.
- Sort expanded session laps by sector times and notes; keep missing sector times last in both directions.
- Give all table headers hover colors and cyan active-sort text, and make shared sortable headers clickable across the whole cell.
- Display session, lap, and experiment timestamps in the system's local timezone.
- Use recorded lap validity for completed ACC laps when available; preserve existing rules for legacy ACC recordings.
- Restore AC Evo track-limits classification when reprocessing recorded laps.
- Measure suspension spikes from raw wheel travel rather than normalized travel, which can collapse to zero when calibration data is missing; distinguish spikes from confirmed rumble-strip impacts.
- Show highest-severity lap insight findings first within each category.
- Report Counter-Steer only for observed steering reversals against continuing corner rotation, not ordinary turns with game-specific yaw sign conventions or unverified rear traction loss.
- Restore sustained understeer and oversteer findings in ACC/AC Evo replays when multiple capture frames share one simulator timestamp.
- Use simulator time for lap insight detection across supported games, independent of recorder arrival time; restore checks on older ACC captures without frame timestamps.
- Show detector findings for the primary lap alongside tune issues in session Analyse, without loading full replay telemetry.
- Stop treating ACC and AC Evo tyre/road vibration as TC or ABS intervention; label ACC physics-signal findings as possible rather than game-confirmed, and use AC Evo's explicit aid-active flags for confirmed findings.
- Keep expanded session lap tables within mobile viewport with internal horizontal scrolling, separate replay actions, and rounded corners.

### Internal
- Enforce complete segment turn coverage against layout facts across committed game geometry, including LMU; reject missing, duplicate, extra, and unnumbered turns without historical gap exemptions.
- Preserve curated segment overrides during generation and apply that protection to Brands Hatch across ACC, AC Evo, and Forza; remove stale Dingle Dell gap exceptions.
- Automatically mark dev-panel segment saves as curated overrides and retain override protection when editing sector boundaries.
- Centralize the Sessions Favorites control in the shared Toggle component with optional star rendering and built-in active styling.
- Keep PR Storybook comparisons advisory for new, changed, and missing screenshots; preserve preview artifacts and warnings when either render is incomplete.
- Keep the SearchSelect Storybook menu open after interaction checks and wait for visual readiness before capture, preventing missing PR comparison screenshots.

## v0.19.0 - 2026-09-28

### Breaking
- Open lap replays from session links; old track/car/lap query links no longer work.
- Older RaceIQ versions cannot open new recordings; keep current version installed to replay captures made with it.

### Features
- Add Le Mans Ultimate support.
- Store recordings from every supported game in a lossless sparse format and convert older recordings in the background; measured raw captures use up to 98% less space while existing laps remain available.
- Preserve real pauses and capture gaps in replay across supported games.
- Live dashboard moved to bottom of sidebar, outside game-specific navigation.
- Use French and Italian interfaces, with expanded German translations across setup, analysis, telemetry, sessions, and assistant screens.
- Review lap-analysis checks by category in Analyse, including findings, clear checks, and unavailable checks.
- Chart each wheel's rotation speed in lap replay when available.
- Toggle racing lines in 3D scenes when track has a line.
- See springs and drivetrain in 3D scenes without View switches.
- See inner, middle, and outer tire temperatures beside separate core readings in 2D and 3D views.
- See Assetto Corsa Evo and Competizione branding on home cards.
- Open Lap Analyse within selected session without choosing car or track again.
- Choose from OpenAI models available to configured API key.
- Delete old or selected lap recordings from Storage settings or Sessions, or opt into age-based automatic cleanup (off by default); keep lap and sector times and session details, with favourites protected from cleanup.
- Find cleanup controls in separate Storage tab, with cache controls in Cache tab.
- Filter Sessions to favourites.
- Use WebGPU for 3D replays, onboarding previews, and model comparisons where available, with WebGL2 fallback.
- Pause 3D scenes without recurring redraws.
- See recent sessions rather than individual laps on game and global home pages, including sessions without laps.
- Expand static lap detection in Analyse for sustained oversteer, tire-pressure imbalance and rapid loss, ACC/AC Evo braking overshoots, observed or inferred aid activity, tire-temperature patterns, DRS left closed on eligible F1 full-throttle straights, ERS depletion, and low corner-exit throttle.
- Sort laps by S1, S2, or S3 sector time in Analyse session lap-selection dialog.
- Seed Forza's recorded pit inlap and outlap for demo data.

### Fixes
- Restore track and car context when opening Compare chats from saved laps.
- Open session-level Analyse from lap Actions using its current menu label.
- Discard stale Compare lap selections from another game, track, or car so valid laps can be selected without mismatch errors.
- Replay recorded frame times across supported games while keeping older recordings without timestamps playable.
- Keep exported lap slices within their source sessions and preserve lap positions after recording conversion.
- Stop invalid recordings from producing misleading replay.
- Do not prompt to convert newly imported recordings again.
- Offer lap reprocessing after older recording conversion finishes instead of interrupting conversion with stale-lap prompts.
- Keep RaceIQ usable and recording during older recording conversion.
- Restore recording-conversion progress after browser refresh in compact “Migrating old recordings” card that shows savings once.
- Reprocess every segment of large imported sessions while keeping lap notes and favourites when lap numbers change.
- Draw ACC track edges and centre lines correctly in installed builds.
- Label brake temperatures clearly in tire diagrams.
- Show Forza's single tire-temperature reading across full-height 2D tire shape rather than inventing separate bands.
- Keep Analyse map overlay menu clickable on narrow screens.
- Mark AC Evo tire surface-profile checks unavailable when only one representative surface reading exists.
- Preserve AC Evo's inner, middle, and outer surface temperatures in newly recorded or reprocessed Analyse laps instead of using one representative reading.
- Resize Analyse telemetry charts with their container instead of stretching traces after layout changes.
- Restore traction-state colors on 3D tire trails.
- Show available surface and carcass temperatures in separate 3D wheel-card rows, using representative readings only where detailed bands are unavailable.
- Use OpenAI-compatible endpoints without saved API keys for auto-tune and driver-profile AI, as already possible for analysis and chat.
- Keep 3D replay grid at one-metre spacing and anchored to track through turns without line flicker.
- Show larger replay tires with mirrored surface-temperature segments on both tread edges, separate carcass and core layers, and brake temperature beside each wheel when available; remove slip-angle and slip-percent labels from wheels.
- Show wheel rotation speed as a positive magnitude in Analyse, including existing recordings.
- Keep Analyse 3D playback responsive on long laps while preserving tire-temperature profiles and input overlays
- Restore full-size 3D car views and temperature-colored brake discs
- Announce simulator-specific tire temperatures with selected units in 3D views
- Load large recorded sessions for lap review without exhausting memory
- Include more detail in exported diagnostics.
- Keep Analyse timelines clear and responsive near recording gaps.
- Enable mouse-wheel zoom on Track Detail maps after track data loads or tabs change.
- Keep telemetry cleanup effective while session compression runs.
- Prevent session reprocessing from restoring removed recordings; retain lap favourites when reprocessing replaces laps and protect newly favourited recordings during cleanup.
- Restore saved fuel consumption in experiment lap metrics.
- Open session import dialog from Sessions toolbar.
- Align settings switch thumbs with their on/off states.
- Clear outdated session recording references when files are already missing during cleanup.
- Refresh cache and recording storage totals while Storage settings stay open.
- Use consistent switch controls for boolean settings and view toggles.
- Restore AI Analysis button on lap replay and label Sessions' per-lap action Replay.
- Run completed-lap tuning analysis only when AI Engineer requests it in an experiment, not during recording.
- Reduce memory use and recording slowdowns during live capture, session compression, and diagnostic recording shutdown.
- Keep Forza Motorsport sessions active through pit service, including missing pit telemetry.
- Mark Forza pit-entry and pit-exit laps invalid when pit-service evidence supports it.
- Record final Forza laps and retain elapsed first-sector time when telemetry resumes.
- Stop treating Forza normalized lateral slip as physical slip angles in lap analysis.
- Avoid wheelspin and traction-loss findings when simulator lacks wheel-rotation telemetry.
- Distinguish partial wheel lockups from wheelspin in lap analysis.
- Keep sustained-event findings consistent across sample rates and recording gaps.
- Avoid flagging flat-out straights and smooth corner throttle as poor pedal control.
- Treat normal aid intervention and unverified corner observations as information, not driver weaknesses.
- Apply equivalent tire-temperature thresholds in Celsius and Fahrenheit.
- Preserve corner racing-line evidence on laps with long straights.
- Avoid treating display-scaled suspension movement as physical bottoming.
- Center Forza steering correctly in lap metrics and driver-style analysis.
- Compute missing lap insights for explicitly requested driver profiles without rerunning them during background refresh.
- Keep overlapping lap-insight computations from overwriting explicitly rerun results.

### Internal
- Bind development UDP telemetry to Forza's default port `5301`, configurable with `RACEIQ_DEV_UDP_PORT`.
- Keep seeded sessions' source metadata consistent with live recordings so conversion eligibility no longer needs a seed exception.
- Verify seeded database upgrades against migrations pending from PR base.
- Seed responsive screenshot databases with converted imports to avoid migration prompts.
- Include seeded raw recordings among conversion candidates so clean seeds exercise migration prompts.
- Expand diagnostic logging.
- Make standalone client tests compile translations before running; repair AI evaluation command and browser test typechecks for release validation.
- Isolate each local Bun test process in its own database so concurrent release suites cannot wipe one another's state.
- Expose a local Storybook base-versus-worktree comparison command without committed screenshot baselines.
- Run `bun dev` concurrently in Git worktrees with branch-specific Portless URLs, independent backend ports, and worktree UDP ports without restarting shared proxy.
- Ad-hoc sign compiled macOS builds so local Playwright servers launch instead of exiting before startup
- Restore synthetic 3D tire-profile showcases for every simulator in Storybook
- Enforce responsive visual baselines in pull-request screenshot CI and publish before/after/diff previews for review
- Fail PR screenshot-render jobs on Storybook test errors after uploading visual artifacts; wait for note-modal interaction readiness in snapshots.
- Align seeded Analyse and landing browser tests with session-scoped review/replay routes, session empty/error states, lap-only selection, and simulator-specific tire labels; exercise responsive Analyse against seeded replay data.
- Build developer-state snapshots only for active subscribers and serialize live telemetry at publication time.
- Cache versioned static lap insights for reuse, stale backfill, and explicit reruns
- Reuse per-frame wheel dynamics across static insight detectors
- Avoid per-frame wheel-speed sorting during effective-radius calculation
- Use linear-time rolling-window analysis for boost-drop detection
- Represent racing-line availability with an explicit per-track semantic contract
- Run every `bun run test:all` suite after failures, then report all failing suites.

## v0.18.0 - 2026-09-18

### Features

- Localize client analysis, telemetry, session-import, and developer-state UI with English and German messages

- Session review lets drivers inspect recorded ACC and AC Evo sessions, see top laps first, and open Analyse
- Live dashboards and Analyse pages show separate tire surface and core temperatures when simulator data provides both
- Live dashboards preserve each simulator's tire-temperature detail, including inner, middle, and outer surface temperatures plus core temperature
- RaceIQ runs on Linux as a non-root Docker image

### Fixes

- Balance-decision tooltips render correctly
- 3D tire trails follow wheel traction states across grip, slip, wheelspin, lockup, and idle
- Analyse AI chat and lap analysis work across configured AI providers
- Live dashboard tire diagrams use available temperatures, compact values, and separate radial surface slices and core temperature
- Live dashboard tire diagrams hide unavailable wear
- ACC pit strategy uses fuel limits because ACC does not provide tire wear
- ACC exports tire temperature only as its core channel instead of labeling reserved shared-memory fields as surface readings
- Recorded telemetry shows accurate surface details and temperature-freshness labels without unavailable readings
- Analyse positions turns and track maps correctly with or without world-position samples
- Analyse aligns peak tire and brake charts by distance while preserving per-wheel detail
- Compare and Analyse keep cursor tooltips synchronized
- Racing-line consistency scores appear only when at least two laps are available
- iRacing driver-profile navigation stays hidden when unsupported
- Lap analysis works with older F1 recordings that lack track or air temperatures

### Internal

- Compare base and pull-request UI renders on the same runner, publish visual changes as warnings, and clear stale UI-change comments and labels when no differences remain
- Run seeded database upgrade verification in PR and release CI when migrations change.
- Cover session review, Analyse, Compare, and navigation flows with seeded browser and Storybook tests
- Add UI-level agent testing.
- Increase Playwright E2E test timeouts by 20 seconds for more reliable CI runs.

## v0.17.0 - 2026-09-16

### Features

- Support optional bearer API keys for OpenAI-compatible endpoints, including local servers and hosted gateways
- Centralize AI provider credentials and endpoint setup, then select configured providers and models per AI feature with searchable controls
- Export one or multiple selected laps directly from Sessions toolbar

### Fixes

- Show F1 live dashboards' fastest valid lap and same-distance current-lap delta without completed-lap fallback
- Fix issues causing unreadable or unfinished recording files and incorrect lap timing
- Fix issue preventing live recording from restarting after deleting the active session

### Internal

- Run frontend theme-contract checks automatically during pre-commit.
- Regenerate and commit telemetry catalog artifacts during release finalization.
- Run Storybook standalone with deterministic offline fixtures and contract coverage.
- Add diagnostic logs that reveal missed telemetry and slow lap saving

## v0.16.0 - 2026-09-06

### Features

- Preserve the current page when switching games from the sidebar, falling back to the game root when unavailable
- Ship optimized GT3 and F1 car models: GT3 54.5 MB → 1.9 MB (52.6 MB saved, 96.5% reduction) and F1 66.4 MB → 6.0 MB (60.4 MB saved, 91.0% reduction), while preserving exterior visuals
- Reduce packaged image payload by 22.8% (18.1 MB across 890 images) and remove stale assets during upgrades

### Fixes

- Keep Analyse Data panel content and layout complete across supported views
- Use consistent shared controls across settings, setup, tuning, analysis, and update dialogs, including clearer selected unit states and keyboard-accessible modal interactions
- Open long recorded sessions in Analyse and Compare without loading the entire capture into memory

### Internal

- Narrow client response helper contracts to the fields each RPC and download path uses
- Pin GitHub Actions workflows to Bun 1.4 for consistent CI tooling
- Fail responsive screenshot CI when either render fails
- Compile all release feature code once and enable runtime overrides for Playwright E2E

## v0.15.1 - 2026-09-01

### Fixes

- Start RaceIQ successfully after installing a Windows release

### Internal

- Increase seeded Playwright E2E CI coverage from five to seven shards

## v0.15.0 - 2026-09-01

### Breaking

- Store primary database as `app.db` and automatically move older `forza-telemetry.db` files; resolve dual-file directories before startup because RaceIQ refuses to overwrite either
- Rename dashboard routes from `/dash` to `/portable` and reorganize sidebar game navigation.

### Features

- Classify imported laps as Mine or Others, filter sessions and owned statistics by ownership, preserve cross-tab selections, and label Compare/Analyse laps with ownership
- Persisted cross-game race results with qualifying, podium, fastest-lap, pit, strategy, and position-timeline summaries, plus idempotent historical backfill
- Configure driver-profile AI output tokens with provider-advertised limits
- Use simulator-independent semantic telemetry for live dashboards while keeping native packet inspection in the development panel and recording bytes unchanged
- Toggle ACC and AC Evo reference racing lines alongside other Analyse overlays in both 2D and 3D views

- Load high-fidelity Compare zoom ranges faster by reusing prepared course-distance alignment data instead of recomputing full-lap spatial alignment
- Detect imported file contents before accepting ZIP/BIN session data and reject unrelated archives
- Improve ACC and Assetto Corsa Evo MoTeC `.ld`/`.ldx` imports with reconstructed racing lines, canonical telemetry, setup/ownership metadata, explicit source limitations, smoother car orientation, and better-aligned replay telemetry.

### Fixes

- Improve lap-line fitting to track boundaries
- Stop showing ACC tire wear and degradation as live data because ACC does not export either channel
- Keep tuning dashboards scoped to the selected simulator and preserve unavailable track coordinates instead of drawing zero-valued positions
- Avoid fetching community leaderboard data during startup; load it when the leaderboard is first requested.
- Preserve every iRacing SDK tick around lap completion so saved laps begin at start/finish without telemetry gaps
- Show iRacing live fuel bars using tank capacity reported by simulator session data
- Show partial throttle and brake correctly in iRacing Pit Crew bars and telemetry traces
- Keep live dashboards from flickering back to Waiting for telemetry, clearly label measured source telemetry frequency, and maintain the configured browser refresh cadence
- Raise Windows timer resolution during ACC, AC Evo, and iRacing capture so native polling no longer collapses onto the default timer tick
- Make stale-session reprocessing recoverable with retry and dismissal actions, accessible progress states, and clear failure feedback
- Skip recordings from games unavailable in the current RaceIQ build during stale-session checks and bulk reprocessing
- Skip unavailable raw captures during stale-session reprocessing instead of failing the entire maintenance run
- Keep newly started session captures from being removed by concurrent storage cleanup
- Open RaceIQ faster by skipping unnecessary historical race-result work during startup
- Show actionable, neutral guidance when AI provider, credentials, or model configuration is incomplete
- Keep iRacing lap replay within saved frame boundaries so telemetry from the following lap is not included
- Report telemetry freshness from each source's own update time and mark incompatible clock domains as unknown instead of current
- Highlight only one fastest lap per sector in session and live lap tables
- Exclude pit-entry and pit-exit laps from pace, sector, consistency, improvement, and theoretical-best metrics
- Preview and import iRacing IBT recordings larger than 128 MiB without upload connection failures
- Ignore one-frame iRacing lap-counter resets that created invalid duplicate lap numbers in session recaps
- Show iRacing steering direction and signed values correctly in live views, Analyse, Compare, and saved recordings
- Roll iRacing wireframe wheels in Analyse when per-wheel rotation telemetry is unavailable
- Show iRacing lateral G-force on the correct side during turns
- Use official iRacing turn labels consistently across Analyse maps, segment lists, comparisons, chats, and tuning insights
- Draw iRacing left-turning oval laps in the correct direction on Analyse track maps
- Restore the moving car pointer on iRacing Analyse track maps
- Honor Analyse and Compare URL state so saved chats open with their AI panel visible and comparison cursor links are preserved
- Restore experiment version loading, editing, deletion, and recovery after the version API rename
- Keep Analyse insight navigation aligned on desktop and move the timeline tracking bar when stepping through events
- Do not report wheel lockups or brake traction loss for iRacing laps when source telemetry cannot identify them
- Show fuel used in litres for iRacing, ACC, and Assetto Corsa Evo instead of treating litres as percentages
- Align game metric contracts with catalog-backed semantic bindings; show Forza source-native Grip Ask and normalized lateral slip while hiding unsupported physical metrics.
- Hide unsupported telemetry channels and label iRacing pit snapshots instead of presenting normalized zeroes as live data
- Keep semantic live dashboards accurate across temperature units, unavailable tire channels, pit state, tire compounds, grip history, and traction indicators
- Resolve car and track names on the global home page in each lap's game context
- Treat tracks without optional boundary geometry as available instead of failed requests
- Open Analyse from home and session recaps without a full-page white flash
- Keep Analyse responsive while loading and playing large laps or recovering from server disconnects
- Keep Analyse 3D playback at configured 60 or 120 FPS while telemetry panels update
- Prevent 2D and 3D Analyse playback from exhausting browser memory during telemetry updates
- Keep repeated client errors and diagnostics logs from consuming unbounded memory, network, and disk space
- Keep the welcome wizard responsive and show throttle and brake input lines in its preview
- Restore lap and session history when upgrading databases affected by overlapping schema migrations
- Keep the Compare loading message hidden after comparison data is available
- Show both lap position markers on iRacing Compare maps when recordings do not contain world coordinates
- Cover the full page when settings are open so background content is consistently dimmed and dismissible
- Use semantic tabs for Analyse visualization modes and Data/Insights navigation
- Keep Compare panel framing consistent by removing the track-map card outline and completing the AI Analysis panel border
- Keep setup track names neutral and expanded setup details free of accent backgrounds
- Keep expanded session lap tables aligned and show sector columns when lap sector timing is unavailable
- Keep older lap telemetry available when legacy storage is the only replay source or a raw capture fails
- Make every app workspace reflow across phone, tablet, odd-shaped, and desktop windows without blocking device or rotation gates
- Match primary button backgrounds to the neutral gray button surface
- Highlight the active sector-blip setting with a cyan border
- Keep analysis and comparison pages usable on wide, low-height displays
- Resize the comparison track map with a persisted splitter and keep the AI Analysis control right-aligned
- Keep Compare map markers, telemetry inputs, and deltas aligned by track position after crashes, spins, shortcuts, and off-track detours
- Keep overlapping Compare lap markers on one shared map position instead of visually separating red and blue dots
- Render Compare overview hover as one white dot while retaining separate lap dots in the zoomed map
- Show corner and straight times on iRacing analysis laps without world-position telemetry
- Keep table text, guide cards, and setup rows consistently scaled without overflowing, and align Tracks sorting with Track Detail tabs without extra divider spacing
- Use one consistent table layout, spacing, alignment, and borderless sortable-header style throughout dashboards and analysis views
- Open Forza setups directly in the tune browser without obsolete Car Tunes and Wheel / FFB tabs
- Place setup car and track filters beside setup actions for faster access
- Use compact, borderless searchable filters for setup cars and tracks
- Remove the setup source-row container styling and keep refresh aligned with its filters
- Keep live telemetry stable during route and game transitions by resolving car names from each packet and skipping invalid track metadata requests
- Group rear setup controls with their populated mechanical-balance section
- Close searchable dropdowns, including Analyse lap selection, after choosing an option
- Show vehicle roll in the correct direction on the Analyse attitude indicator
- Keep Analyse attitude indicator and roll/pitch readouts moving while replaying saved laps
- Restore Analyse Data panel rows, section grouping, source-native tyre temperatures, copied values, F1 ERS/DRS details, and green throttle traces on both 2D and 3D views
- Reduce unnecessary network traffic during update checks when release tags are unchanged
- Keep live track maps from repeatedly refreshing track boundaries after boundary data loads

### Internal

- Read release notes from GitHub release bodies instead of downloading release-note assets
- Use explicit comprehensive Storybook stories for visual baselines so shared layouts cover every supported field without simulator fixture churn
- Benchmark telemetry parser and replay performance with reproducible Mitata CPU guardrails and separate report-only storage I/O measurements
- Stabilize benchmark regression checks with paired CPU samples, retained-heap probes, and counterbalanced base/current runs
- Speed Vite development startup with compact locale modules, no development declarations, cached unchanged compiles, and pinned Inlang compiler modules
- Replace first-party Zustand stores with TanStack Store and add development-only unified TanStack Devtools panels
- Parallelize Bun unit and integration test execution with dedicated suites and isolated databases
- Reject ordinary tests that are missing from or duplicated across unit and integration shards in local hooks and CI
- Keep benchmark comparison checks green for fork pull requests when comment permissions are read-only
- Speed Storybook visual snapshot CI with a test-optimized static build and concurrent workers
- Replace Biome with Oxc for repository linting and formatting
- Consolidate game raw telemetry routes behind one dynamic route and default seeded E2E runs to two workers
- Split seeded Playwright coverage across five fully parallel 15G shards to reduce runner memory pressure
- Document DeepWiki MCP as the preferred first pass for codebase discovery
- Catch repository-wide staged lint violations before commit and generate localization modules before root type-checking
- Preserve complete exports when startup-job tests mock background schedulers
- Cache prepared Compare course-distance alignment indexes per lap pair and reuse them across base and range requests to reduce repeated spatial work
- Cover Compare cursor and map-marker alignment with focused unit and seeded browser regressions
- Keep tune prompt formatting compatible with game-specific setup blobs
- Require repo-wide Biome and root TypeScript checks in CI, backed by the Biome 2.5.6 schema and recommended preset syntax
- Allow telemetry catalog validation to bootstrap when the base branch has no committed catalog
- Deduplicate telemetry catalog provenance hashes so generated review diffs stay focused on meaningful mapping changes
- Organized automated tests by domain, split oversized suites, and centralized shared test support
- Use compact real iRacing Daytona telemetry with a complete pit cycle and live estimated-lap replay in seeded development data
- Distinguish clean page reloads from unexpected browser termination in client diagnostics
- Keep production builds from bundling development-only Mastra dependencies
- Added complete telemetry-first semantic catalog with units, descriptions, per-game fidelity mappings, full parser/setup source inventories, stable iRacing SessionInfo setup leaves, detailed sector relationships, and persisted detailed tire temperatures
- Restored live-dashboard Storybook runtime context and added same-renderer local visual comparison before canonical Linux baseline generation
- Expanded visual regression coverage to 97 fixture-seeded responsive app states plus 17 Storybook states, covering every game, high-risk screens, track and experiment details, reusable primitives, navigation, dialogs, and viewport-positioned menus
- Added a local main-versus-worktree UI comparison report using the same responsive and Storybook screenshot inventory as pull-request previews
- Compare screenshot previews against each pull request's base branch and revision instead of current main
- Deterministic iRacing recording and replay coverage through the production parser pipeline
- Preserve complete iRacing SessionInfo YAML in recordings while keeping historical captures replayable and telemetry deltas compact
- Add fixture-seeded cross-game route and lap playback end-to-end coverage
- Completed fixture-seeded browser workflow coverage across Sessions, Analyse, Compare, Driver, Experiments, Chats, Tracks, Cars, Setups, Dash, developer tools, compiled binaries, and emulated devices
- Define setup form sources through typed catalog entries and expose iRacing setup metadata for future setup views

## v0.14.0 - 2026-08-05

### Features

- Analyze recent driving trends across up to 30 laps, with measured style, consistency, time-loss, and optional AI coaching
- Run versioned tuning and driving experiments in ACC and AC Evo, with setup changes, coaching drills, lap review, and car-or-driver focus
- Import MoTeC logs as normal sessions for analysis, comparison, and experiments
- Export and import individual laps or complete sessions as portable compressed captures
- View release history in Settings and see the installed version in the sidebar
- Move app navigation from the top bar into a left-hand sidebar, with a responsive mobile navigation drawer
- Copy AI Compare conversations as JSON and resume or regenerate analysis chats with complete persisted history
- Generate detailed, sector-aware lap-analysis results with consistent provider and settings handling
- Automatic driver profile metrics with optional, configurable background AI coaching and auditable run history
- Runtime-discovered iRacing cars and tracks, resolved by the SDK's native identifiers
- Support for iRacing's source-defined sector layouts, including two-sector ovals and layouts with more than three sectors
- View all release notes since your installed version in the app

### Fixes

- Keep unfinished game integrations and experiments out of production releases
- Make settings, onboarding, analysis, comparison, and experiment controls clearer and more consistent
- Show actionable guidance when AI provider, credentials, or model configuration is incomplete
- Keep chat drafts, submitted prompts, loading states, and conversation history consistent across AI surfaces
- Restore setup-seeded experiment branches and make branch deletion explicit
- Improve setup browsing with faster filters, clearer track and car context, and direct Forza tune access
- Keep analysis tables, tabs, maps, cards, and responsive layouts aligned across desktop and compact displays
- Improve session and sector tables when timing data is sparse or unavailable
- Show every registered game in storage settings, including games without recorded sessions
- Keep connection status, theme tokens, button surfaces, and sector-blip selection visually consistent

### Internal

- Renamed generic session recorder API to reflect support for UDP and shared-memory telemetry
- Centralized settings-aware AI provider resolution with request-scoped credentials and shared readiness handling
- Stabilized Storybook dashboard capture readiness, aligned PR preview comparison with Playwright's material-diff policy, and restricted baseline writes to the pinned Linux renderer
- Made Storybook snapshots own an exact-port server and retry cold preview preparation
- Restored the ACC live-dashboard fuel bar in fixture-backed previews
- Consolidated live dashboard routing across all supported games while preserving game-specific URLs
- Consolidated per-game car, track, and compare routes into shared dynamic game routes
- Added a disposable development database seed from committed telemetry fixtures
- Consolidated shared sessions, chats, analysis, driver, and experiment routes across all supported games
- Tolerate sparse screenshot antialiasing differences while preserving substantial visual regression reporting
- Centralized theme-overridable frontend colors, typography, tracking, surfaces, semantic states, telemetry, game branding, manufacturer, and team design tokens
- Added focused CSS resolution adapters for Canvas and uPlot renderers, backed by theme contract and Storybook snapshot coverage
- Updated workspace dependencies and regenerated root Bun lockfile
- Use `import.meta.dirname` in Vite config for native config-loader compatibility
- Avoid initializing Mastra observability during standalone database seeding
- Close disposable seed-test SQLite clients before removing temporary data directories

## v0.13.0 - 2026-07-16

### Features

- New lap insight detectors and server-side computation
- Static corner names and sector data from track geometry
- Session recap card with sector-coloured track map
- Curated turn numbers and track Info pages for expert guides
- AC Evo car and track extraction updates

### Fixes

- Separate Power and Torque rows in analysis
- Correct ACC centreline for corner detection
- Correct AC Evo track and car resolution

### Internal

- Backfilled from the pre-changelog GitHub release body

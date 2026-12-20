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

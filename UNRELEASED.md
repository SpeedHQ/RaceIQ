### Features
- Keep experimental Gran Turismo 7 support disabled unless explicitly enabled.

- In Settings, automatic iRacing capture now lives on the iRacing entry under Games.
- Replay spectate shows the installed Forza Motorsport track scenery, with textured road, kerbs, grass and billboards, and the lap's own car model, like AC EVO and F1 25.

### Fixes
- Restore more AMS2 track outlines and display AMS2 track lengths to three decimal places.
- Forza replay uses the bundled car without a server error when the game is not installed.
- Starting a new session no longer creates a speculative lap boundary in the preceding recording.

- Startup cleanup skips sessions created while RaceIQ is opening, protecting new recordings.
- Recordings save, close and replay correctly on Windows.
- Recording storage upgrades on Windows no longer fail while showing progress.
- Keep ACC laps readable and exportable when recordings include opponent data.
- In Settings, the Connection page now explains that Forza Motorsport and F1 25 share the same UDP port.
- Going back to Home from a game page no longer shows an error screen.

### Internal

- Upgrade Bun and its type definitions to 1.5.0 across local tooling, containers, and CI, compile the server binary ahead of time with `bun compile`, and replace `fflate` with Bun's native ZIP support.
- Browser import E2E specs import one-lap capture slices and stub catalogue pagination instead of importing whole sessions.
- Affected test selection no longer selects every directory-scanning test for root files such as `UNRELEASED.md` or for common basenames, and follows `bun run <script>` calls to the script's entry file; recent commits select about a third fewer integration and unit tests.
- Isolate the legacy LMU opponent-removal integration test from background indexing and keep seeded LMU opponent-index dependencies stable across Playwright lanes. Stabilize Playwright checks for Forza tune cloning and F1 Spectate layout.
- Recording test fixtures can be prepared from a fresh checkout before the session output directory exists.
- `bun run dev` runs the crash-handling bootstrap, so fatal dev-server errors land in `data/crash.log` beside the dev database and `raceiq.log`.
- Live Spotter and Race Engineer radio (voice packs, damage, pace and opponent callouts, Engineer Replay) and F1 25 experiments are on in development and CI builds and off in release binaries, which hide their UI, routes and voice-pack checks. The radio's server routes, UI and generated voice-pack source audio live in the `@raceiq/live-engineer` feature package (unused `qwen-v1` clips removed), and the callout engine and wire contracts in `@raceiq/live-engineer-core`.
- Local dev worktrees share one Turbo cache in the OS temp directory (CI unchanged); `bun run turbo:clean` deletes it.
- Faster CI: every workflow restores one Bun package cache saved once per platform, browser E2E shards skip full-history checkout and upload smaller artifacts; API-only and pure-logic E2E checks moved to Bun unit/integration tests, and recording suites parse each recording once.
- The Windows desktop app copies backend crash output into `raceiq.log`, so native crashes such as shutdown exit code 3 leave a readable cause; the log also records memory use at startup and on main-thread stalls.

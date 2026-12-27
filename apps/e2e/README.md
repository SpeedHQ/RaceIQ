# RaceIQ Playwright suite

This suite owns route-level browser tests and screenshot evidence. It is separate from `apps/client/playwright.config.ts`, which runs Storybook snapshot tests against isolated client components. Run this suite from `apps/e2e/` so package scripts, relative server commands, and generated paths keep their expected working directory.

## Projects

| Project | Match | Server/data |
| --- | --- | --- |
| `fresh-install` | `fresh-install/**/*.spec.ts` | Fresh compiled or dev app |
| `tunes` | `tunes/**/*.spec.ts` | Tunes app |
| `seeded-analyse` | `seeded/analyse/**` | Seeded app |
| `seeded-compare` | `seeded/compare/**` | Seeded app |
| `seeded-live` | `seeded/{live,raw,dash,dev-tools}/**` | Seeded app |
| `seeded-experiments` | `seeded/chats/**` | Seeded app |
| `seeded-home` | `seeded/{landing,driver}/**` | Seeded app |
| `seeded-routes` | `seeded/routes/**` | Seeded app |
| `game-lmu` | `packages/game-lmu/test/e2e/browser/**` | Seeded app |
| `seeded-analyse-last`, `seeded-live-last` | `analyse/core-flow` and `dev-tools/server-import`; Playwright teardown projects, so they run after the rest of their area and with it | Seeded app |
| `lap-replay` | `packages/lap-replay/test/e2e/**/*.spec.ts`, excluding native GPU specs | Seeded app |
| `settings` | `packages/settings/test/e2e/**/*.spec.ts` | Seeded app |
| `setups` | `packages/setups/test/e2e/**/*.spec.ts` | Seeded app |
| `lap-replay-webgpu` | Package-owned native Spectate camera and transition specs | Seeded app with a WebGPU adapter (hardware or software) |
| `record-demo` | `recording/demo.spec.ts` | Seeded replay with GPU launch flags |

The names, spec directories and last-run specs live in `packages/tooling/ci/e2e-project-inventory.ts`; `config/projects.ts`, the CI planner and the local runner all read it. Every spec under `tests/seeded/**` must belong to exactly one project (`packages/tooling/test/selection/integration/affected-verification.test.ts` fails otherwise), so a new `tests/seeded/<area>/` directory must be added to `seededAreaDirectories`, to `packages/tooling/ci/e2e-project-timings.json`, and to a `browser:seeded-*:impact` task in `turbo.json` and `apps/e2e/turbo.json`.
`record-demo` waits for the seeded area and route suites and all feature projects to finish before frame capture because they share seeded server state.

From the repository root, `bun run record:demo` builds the app and selects this suite's configuration and seeded server. For a short capture after building, run `E2E_SERVER_MODE=compiled PW_SERVER_SET=seeded DEMO_MAX_FRAMES=3 bunx playwright test --config=apps/e2e/playwright.config.ts --project=seeded-setup --project=record-demo --no-deps --workers=1` from the root. This runs migration setup before capture without the ordinary seeded suites; the one-worker limit preserves their order.

UI screenshot captures are not E2E tests and live in `ui-screenshots/`, outside `tests/`: `marketing-screenshots.config.ts` runs `ui-screenshots/marketing.spec.ts`; `responsive-screenshots.config.ts` runs `ui-screenshots/responsive.spec.ts`. They reuse the seeded server harness. PR CI runs responsive captures for the base-vs-PR "App UI changes" comment; set `RACEIQ_SCREENSHOT_BASELINE=1` when capturing an older revision with current specs so cases for UI absent there are skipped.

The main config uses `tests/` as `testDir`; no E2E specs belong at `tests/` root. Screenshot capture uses dedicated configs. Workers default to `PW_WORKERS`, otherwise a quarter of the CPU threads locally (CI pins `PW_WORKERS=1`). Compiled runs start one seeded server per worker, each restored from the same snapshot on its own ports and data directory, so seeded tests run in parallel without sharing server state; files whose tests depend on order declare `test.describe.configure({ mode: "serial" })`. `support/server/start-servers.ts` boots every server concurrently and opens `PW_SERVERS_READY_PORT` (default `3139`) once all of them answer. Local runs skip Playwright traces because recording them for every test costs about a quarter of the run; set `PW_TRACE=retain-on-failure` to keep traces for failing tests. CI keeps failure traces.

The `lap-replay-webgpu` project requires a WebGPU adapter and fails rather than skips if one is unavailable. Software adapters are allowed, so a passing run does not guarantee hardware coverage. Each test attaches adapter metadata, including `isFallbackAdapter`, to its results. It selects ANGLE Metal on macOS. On Windows it uses ANGLE D3D11 and the full Chromium channel, which bundles the DXIL shader libraries missing from the headless-shell distribution. Zoom-reversal checks synchronize with rendered mid-snap frames so browser-driver latency cannot move the input beyond the transition. CPU-compatible Spectate camera and full-range zoom scenarios remain in the cross-platform `lap-replay` project.

CI schedules this project only on `mars-macos-2vcpu-6g`. The Ubuntu runner's software adapter can initialize successfully and then lose the device during close-zoom rendering. The other browser projects keep their existing runner selection.

Root `test:e2e` (including `test:e2e:compiled`), its `fresh`/`tunes`/`seeded` variants, and root `screenshots` use `packages/tooling/run-browser-verification.ts`: this cross-platform runner builds the production app with both F1 experiments and iRacing adapter flags, then starts compiled-server verification. Outside CI it keeps the seeded snapshot in `apps/e2e/test-data-seed-cache/`, keyed by the same seed inputs as the CI cache (fixtures, importer and migration code, `apps/e2e/support/`, `bun.lock`, including uncommitted edits), and reseeds only when that key changes. `build:browser` exposes the feature-enabled build alone; ordinary `build` and release builds retain default feature settings. `ui:diff` builds both compared revisions with those flags before compiled responsive captures; `ui:diff:storybook` remains Storybook-only. The general `bun run test` sequence also performs a feature-enabled browser build immediately before Playwright E2E.

`bun run test:e2e --affected` runs only the projects whose Turbo impact task changed against the merge base with the default branch, counting uncommitted and untracked edits. After a project passes, the runner stores a receipt keyed by that impact task's hash in `.turbo/e2e-receipts/`; a later `--affected` run skips projects whose current hash already has a receipt. Add `--force` to ignore receipts. Plain `bun run test:e2e` always runs every project. Receipts are local only: they are never read or written when `CI` is set, when extra Playwright arguments narrow the run, or for flaky or partially run projects. Deleted files and `package.json`/`turbo.json` edits select every project.

## CI runners

The planner (`packages/tooling/ci/e2e-runner-plan.ts`) splits features longer than the per-lane target and packs features and parts onto runners with three lanes each, using the times in `packages/tooling/ci/e2e-spec-timings.json`. On each runner, `packages/tooling/ci/run-feature-e2e.ts` runs one feature per lane at a time, each with its own Playwright process, server, ports, database, output directory and time limit (three times its recorded time, at least 5 minutes). A failure does not stop the other features. Every log line starts with the name of its feature. Each writes a receipt, and `CI result` fails and names any feature whose receipt is missing or did not pass.

## Commands and server modes

```sh
cd playwright
bun install
bun run typecheck
bun run build
bun run test                         # build, then full Playwright run
bunx playwright test --project=seeded-analyse
E2E_SERVER_MODE=dev PW_SERVER_SET=fresh bunx playwright test --project=fresh-install # direct dev-mode diagnostic only
```

`E2E_SERVER_MODE` is `compiled` by default and accepts `dev` or `compiled`; canonical verification commands use compiled production binaries. Compiled mode launches `dist/raceiq` (`raceiq.exe` on Windows); build first. Dev mode launches Bun server and Vite client and is for deliberate developer diagnostics, not canonical visual verification. `PW_SERVER_SET` accepts `all`, `fresh`, `tunes`, or `seeded` and limits web-server instances. `PW_SCREENSHOT_ONLY=1` omits tunes server; pair with `PW_SEED_SCREENSHOTS=1` for read-only parallel screenshot capture. Port and data overrides are `PW_FRESH_INSTALL_*`, `PW_TUNES_*`, and `PW_SEEDED_E2E_*` (`PORT`, `CLIENT_PORT`, `UDP_PORT`, `DATA_DIR`). `RACEIQ_APP_ROOT` overrides repository root for dev launcher subprocesses. `CI` controls retry/reporter defaults; `PW_SCREENSHOT_WORKERS` controls screenshot worker count.

Generate marketing images in `assets/screenshots/` with `E2E_SERVER_MODE=dev PW_SERVER_SET=seeded PW_SCREENSHOT_ONLY=1 PW_SEED_SCREENSHOTS=1 bun run screenshots` from `apps/e2e/`. To refresh Home only, append `--grep 'screenshot: home$'`. The `compare-spectate` capture renders the installed F1 25 track scene, so set `F1_25_DIR` to the F1 25 install directory when capturing it; it fails without it. The Home capture waits for dashboard metadata and loading panels to finish; it fails instead of saving a loading or error state. This screenshot-capture runner is separate from E2E projects. The root-level `bun run screenshots` command generates responsive evidence, not these marketing assets.
Storybook screenshot tests create missing baselines on first run and compare them on later runs.

Launchers and screenshot database seeding live together in `support/server/`. They resolve repository root from their deeper location before starting application processes.

Seed scripts decode checked-in source fixtures and store sparse captures before seeded E2E servers start. Legacy full-frame recordings are rejected by `POST /api/laps/import`; disposable import tests use sparse captures exported from the seeded database.
Fresh-install wizard attempts reset both `settings.json` and the isolated database's dashboard access state, including login sessions and the configured-access marker. Resetting settings alone does not restore the pending password choice after a completed attempt. The persisted-settings assertion uses the fixture's explicit IPv4 loopback listener instead of relying on `localhost` address selection.

Specs that validate analyst output import the pure schema from `@raceiq/backend-core/ai/output-schema`. The server's `ai/schemas` module also owns setup-catalog validation and must not be loaded by the Node-based Playwright discovery process.

Seeded Analyse readiness checks use the lap timeline rather than data-panel headings. iRacing renders recorded telemetry as definition lists, input meters, and wheel tables instead of the shared 3D/2D vehicle panel; assertions must read the individual channel value from that layout. Committed iRacing recording replay exercises stream delivery and reconnect, but does not count as fresh live SDK telemetry, so the live dashboard remains in its waiting state.

Comparison routes default to Spectate. Track-catalog navigation checks wait for its named time-delta status; saved Compare chat checks assert the expanded AI Analysis control and visible panel rather than the former AI Compare heading.


Recording-location migration coverage lives in `tests/fresh-install/recording-location-migration.spec.ts`. It verifies that an empty recording folder reports no files to organize and shows no migration dialog.

```sh
E2E_SERVER_MODE=dev PW_SERVER_SET=fresh bunx playwright test tests/fresh-install/recording-location-migration.spec.ts --project=fresh-install --workers=1
```

## Release-tag to main upgrade smoke

`bun run test:upgrade` runs the release-to-main smoke in an Ubuntu Playwright container with a twenty-minute test ceiling. It checks out the latest published stable release, installs its dependencies, and replays its default fixtures into a disposable preparation database. The fixture builder converts sparse sessions to per-lap storage, then verifies every seeded session has a matching manifest, lap bindings, and strictly decodable files. Only then does the harness seed the base installation with the prepared database. The base app never starts with unsplit data. The test then checks out the fetched `origin/main`, reinstalls dependencies, and starts it against the same base data. The caller's working tree and application data are never switched, reset, or mounted.

The released checkout uses the exact Bun version declared in its `packageManager` field for its frozen install, seed, and application processes. The main checkout uses the launcher image's Bun version.

Docker and Bun are required on the launcher host. `RACEIQ_UPGRADE_PREVIOUS_TAG` optionally pins the baseline; otherwise GitHub's latest published stable release is used. The base must support per-lap split fixtures (`v0.22.0` is the tested baseline). `RACEIQ_UPGRADE_REPOSITORY` optionally supplies an HTTPS clone URL; otherwise the current repository's origin is used, with GitHub SSH origins normalized to HTTPS. `GH_REPO` selects release metadata. `GH_TOKEN` or `GITHUB_TOKEN` authenticates GitHub; the launcher can reuse the host's `gh auth token` without mounting host credentials. Only diagnostics are bind-mounted out, to `RACEIQ_UPGRADE_ARTIFACTS_DIR` (default `apps/e2e/test-results/source-upgrade`).

The running container is named `raceiq-upgrade-smoke-<launcher-pid>` (printed by the launcher). Use `docker logs -f <container-name>` to follow the resolved release and main SHAs, fixture preparation, seed installation, browser-driven setup and organization, and preservation checks. The launcher also saves `docker-run.log` and timestamped source logs in the artifact directory. The container is removed when the run exits.

Run `bun run test:upgrade --replay` to retain trace and video recordings even when the test passes, then open the recordings in the local Playwright Trace Viewer after Docker exits. The viewer serves on loopback and opens your default browser; inspect screenshots, DOM snapshots, actions, network traffic, and logs step by step. Press Ctrl+C when finished. Failed tests also open their available recordings and retain their failing exit status after the viewer closes. If the run produces no trace, the launcher reports that instead of opening an earlier run's recording. Other arguments still pass through to Playwright. Local dependencies must be installed (`bun install`) for the viewer; no host browser download is required.

The image includes only the smoke harness, never host dependencies, fixtures, or secrets. Seed inputs and the split implementation come from the released checkout. The smoke verifies zero pending recording splits on both versions, completes applicable setup and recording organization dialogs through the browser, and waits for startup reconciliation on main. It verifies that session IDs for FM2023, F1 2025, ACC, AC Evo, iRacing, LMU, and AMS2 survive the transition.

Seed replay has a ten-minute deadline; split publication and validation have five minutes. Missing fixtures, failed jobs, unreadable chunks, or incomplete lap bindings fail preparation before the base database is installed. The runtime seed keeps the canonical recordings retained by RaceIQ alongside the published splits.

CI runs this test only in the release workflow, in a dedicated Ubuntu job. Draft-release creation requires its success even when the broad Playwright suite is skipped. Source-server logs, ref metadata, and browser evidence are uploaded on failure. This proves the specified source-checkout transition in Ubuntu Docker, not operating-system installer behavior.


## Known seeded coverage gaps

Confirmed unresolved coverage gaps live in [Test Coverage Gaps](../../docs/project-status/test-gaps.md), including AC Evo valid-session telemetry reuse. The seeded AC Evo invalid-session check remains active; no case is skipped for that fixture limitation.

Track catalog checks cover the Debug tab in dev mode and assert its absence in compiled production mode. Cleanup fixtures inspect captures under `<game>/own`; setup deletion teardown removes the setup before deleting its disposable sessions and their laps.

## Race Engineer questions

The scenarios are defined in the [questions contract](../../docs/plans/race-engineer-questions-contract.md#end-to-end-scenarios). `answers` and `callouts` are `tests/seeded/live/race-engineer-*.spec.ts`. They start their own app, send a recorded race to its UDP port and answer with the scripted model in `support/fake-model.ts`, so the tool results in the model's requests are the app's own. Expected values come from the game's bytes in the recording. `voice` is `voice-chat/race-engineer.spec.ts` in the separate voice suite, which installs the speech engine and models on first use:

```bash
cd apps/e2e && bunx playwright test -c voice-chat.config.ts race-engineer
```

S18 also runs in the voice suite, with a spoken wake word.

Unless they start with `packages/`, paths in the last column are under `apps/backend/test/`. Those tests use the real live worker or its query code for situations that these recordings do not contain.

| Scenario | Browser test | Also covered by |
| --- | --- | --- |
| S1 | `answers` | `live-engineer/race-engineer-conversation.test.ts` |
| S2 | `callouts` | `live-engineer/race-engineer-conversation.test.ts` |
| S3 | `answers` | `live-engineer/race-engineer-conversation.test.ts` |
| S4 | `answers`; a worker that restarts is not covered here | `live-engineer/race-engineer-{conversation,queries}.test.ts` |
| S5 | `answers`: sector losses and order | Invalid and pit laps, causes: `live-strategy/{segment-lap-history,engineer-queries}.test.ts` |
| S6 | `answers`: unknown corner, duplicate name, one lap | Track without corners: `live-strategy/segment-lap-history.test.ts` |
| S7 | `answers`: dropping back | Other catch states, overtakes: `live-strategy/{catch-estimate,gap-lap-history}.test.ts` |
| S8 | `answers`: qualifying, no rival data | Leading, classes, pitting target, best laps outside a race: `live-strategy/gap-lap-history.test.ts` |
| S9 | `answers`: long and empty answers | Other providers: `live-engineer/race-engineer-conversation.test.ts`. Hostile name: `packages/assistant/test/live-race-engineer.test.ts`. A scripted model cannot prove a refusal |
| S10 | `answers` | `live-engineer/race-engineer-conversation.test.ts` |
| S11 | `voice`; the missing speech model is in `answers` | Callout echo: `live-engineer/race-engineer-conversation.test.ts` |
| S12 | `answers`: F1 and Forza, limits | Every game: `live-strategy/engineer-session-data-games.test.ts` |
| S13 | `answers`; joined mid-session in `callouts` | `live-strategy/race-lap-history.test.ts` |
| S14 | `answers`: unfinished, just started and just ended lap | Unchanged recording, unreadable lap: `session-capture/live-lap-reader.test.ts` |
| S15 | `answers`: corner, phase and measured range | Patterns, single events, missing slip data: `packages/analysis-core/test/lap-analysis/live-dynamics{,-games}.test.ts` |
| S16 | `answers`: three corners against the car ahead | AC Evo coordinates: `live-strategy/ac-evo-gaps-pipeline.test.ts` |
| S17 | `answers`: biggest losses, qualifying | Pit, invalid and incomplete laps, a rival who left, no rival data: `live-strategy/engineer-queries.test.ts` |
| S18 | voice suite | Waiting for the question, his own voice, languages: `live-engineer/race-engineer-conversation.test.ts` |

## Data safety and generated output

Launchers create configured E2E data directories and delete only their SQLite database files at startup. They preserve non-database fixture files and do not perform teardown cleanup. Seeded tests share one isolated server per shard; tests that mutate notes, imports, sessions, or settings must restore their own state. CI containers are disposable.

E2E launchers set `RACEIQ_E2E=1`, which disables automatic native game discovery so a simulator running on the developer's machine cannot alter fixture state. Captured-data imports, application HTTP routes, workers, and explicitly replayed UDP traffic still use their real production paths. Historical upgrade fixtures install and seed with the Bun version declared by the pinned release while retaining frozen-lockfile installation.

Compiled E2E CI prepares seeded data once in a prerequisite job. Before upload, it checks SQLite integrity and foreign keys, replayable lap coverage for all five seeded games, capture availability, and telemetry readability, then checkpoints the WAL. The artifact contains `app.db` and generated `sessions/` captures; database capture references are portable paths rather than producer-specific absolute paths.
Compiled E2E CI prepares seeded data once in a prerequisite job. Before upload, it checks SQLite integrity and foreign keys, replayable lap coverage for every configured seeded game, capture availability, and telemetry readability, then checkpoints the WAL. The artifact contains `app.db`, chat memory, and generated `sessions/` captures; database capture references are portable paths rather than producer-specific absolute paths.

Linux compiled E2E jobs reuse the upstream Linux `raceiq-dist` artifact instead of rebuilding the client and server in every shard. Other platforms build their own binary; callers without an artifact still build locally. CI runs Bun with `BUN_OPTIONS=--smol` so replay allocations are collected sooner within the runner's memory budget.

Seeded shards and the `tunes` job download that artifact and set `PW_SEEDED_DATABASE` to its database path, resolved relative to the repository root. Both launchers reset their private database, copy the artifact's database and referenced captures into the job's data directory, rebase capture paths, and skip fixture imports. Local launchers (`bun run test`, the `bun run test:e2e*` scripts, and each feature package's `test:e2e`) go through `packages/tooling/test/seeded-database.ts`, which prepares one snapshot per run for every seeded server; set `PW_SEEDED_DATABASE` to an existing snapshot to skip that step. Standalone `bunx playwright test` runs without this override still seed normally. Import and conversion tests continue exercising real imports. Generated `playwright/test-data-*` directories are ignored by Git.

Capture restoration includes manifest-referenced chunks, opponent companions, and capture archives. Session and live-capture database references are rebased to each shard's private directory. Source assets and destination directories must remain inside their respective roots after symlink resolution. The local all-tests runner creates a unique temporary seed producer directory and removes it after the suites finish.

Playwright output goes to `apps/e2e/test-results/`. Responsive captures go to `apps/e2e/screenshots/` (mobile captures under `screenshots/mobile/`). Both are generated artifacts and must not be committed. Seeded data under `test-results/` is disposable.

## Recorded test times

`packages/tooling/ci/e2e-spec-timings.json` holds the median test time in seconds per feature and spec file, without setup. `splitFeature` in `packages/tooling/ci/e2e-runner-plan.ts` uses these times to divide a long feature into parts. A file without a time counts as the median of its feature, or of all files when the feature is new. Parts are named like `race-strategy 1/3` and come from the spec files on disk, so a new spec runs without a recorded time.

A part passes its files to `packages/tooling/playwright-ci.ts` as a JSON list in `PLAYWRIGHT_SPEC_FILES`. Without that list, the whole project runs.

With `CI` set, Playwright also writes `test-results/e2e-report.json`. Each successful CI job uploads it as `e2e-report-<artifact name>`, and GitHub keeps it for 30 days. To update the times from finished runs, use at least three runs:

```bash
bun packages/tooling/ci/update-e2e-timings.ts --runs <id>,<id>,<id>
```

The command needs the GitHub CLI. For reports you already have, use `--reports <directory>` with one folder per run. The command ignores failed runs and removes files that no longer exist. It changes a time only when it has at least three values, and it lists spec files without a time.

The `Update E2E timings` workflow runs this every Monday and opens a pull request. GitHub does not start checks for a pull request that a workflow opened; close and reopen it to run them.

## Responsive visual baselines

Pull-request screenshot CI renders every responsive screenshot case twice in the same runner environment: once from the PR and once from its current base revision. Both renders use compiled production apps built with both F1 experiments and iRacing adapter flags enabled. Each shard builds its revision before rendering; the base render uses the PR's screenshot spec so renamed selectors do not break baseline capture. The base render is the visual baseline. Screenshot-only menu cases use keyboard activation so overlapping controls in the base revision do not prevent capturing visual differences. Pixel differences at or below the shared 1% tolerance are treated as rendering noise; added, removed, resized, or materially changed screenshots fail the `screenshots` check.

Dashboard render CI uses two shards (`--shard=1/2` and `--shard=2/2`) with three workers each for both revisions. Each shard captures half of the screenshots; the collector merges both artifacts before comparison.

Failed comparisons still upload the `pr-screenshot-preview` artifact and publish before/after/diff images in the PR UI-change comment. Review those images before accepting a visual change.

To update the baseline intentionally:

1. Run `bun run ui:diff` locally and inspect `.ui-diff/report.html`.
2. Push the UI change and confirm the PR preview artifact/comment shows only intended differences.
3. Merge the reviewed PR. Its renders become the base revision for later PRs; responsive PNGs remain generated artifacts and are not committed.

## Adding coverage

Add a spec only for the happy path of a main user journey that has none; regressions and edge cases are [unit tests](../../docs/contributing/testing.md#browser-tests-are-smoke-tests). Put it under its domain in `tests/` and update the matching project only when its path or server needs differ from existing definitions. Keep project names, test titles, assertions, serial/stateful behavior, cleanup, and generated locations stable when moving coverage. Put reusable browser assertions/data in `@raceiq/e2e-support` (`packages/e2e-support/src/support/`) under their owning domain; keep shared error collection in `packages/e2e-support/src/support/browser-errors.ts`. See `tests/README.md` for taxonomy and size guidance. Add a focused config/support module only when it owns a coherent contract; avoid compatibility aliases and root-level spec files.

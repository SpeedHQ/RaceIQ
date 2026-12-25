# End-to-end testing

This page is source of truth for RaceIQ browser audits. It separates semantic checks from visual evidence and records what still needs a real seeded run. A green screenshot is not proof that telemetry semantics, route data, or unsupported values are correct.

## Status

**Audit result:** complete for committed fixtures and locally executable browser scope as of 2026-08-04. Latest repository gate: 2,734 tests passed with one documented skip. Previously recorded browser gates remain: dev-server `seeded-e2e` passed 169 tests with three fixture-conditional skips; compiled `fresh-install` passed 34 tests; compiled `tunes` passed 7 tests; responsive screenshots passed all 97 registry cases; Chromium device projects passed both owned mobile/tablet cases; screenshot registry and telemetry catalog checks passed.

**Acceptance boundary:** local results prove committed replay/parser behavior, browser workflows, compiled Windows binary parity, responsive viewports, and Chromium device emulation. They do not prove GitHub-hosted CI execution, physical-device behavior, configured AI response quality, or telemetry transitions absent from committed recordings. Those limits remain explicit below rather than being counted as unsupported product behavior.

## Coverage model

Use four kinds of evidence. Do not substitute one for another:

| Evidence | Proves | Does not prove |
| --- | --- | --- |
| Functional E2E | Route loads, controls work, API writes/reads, lap identity and field semantics | Pixel fidelity |
| Responsive screenshots | Layout, clipping, responsive breakpoints, visual state | Semantic correctness or data provenance |
| Storybook snapshots | Reusable component states and visual contracts in isolated renderer | Route integration, adapter/parser behavior, native telemetry |
| Native recordings/replay | Real adapter packet/frame parsing, lap boundaries, field availability | Browser layout or every route interaction |

Functional E2E and screenshots share reusable seams: seeded database, route-case matrix, stable `data-testid`/accessible labels, and deterministic playback clock. Keep assertions at seams rather than duplicating per-game page scripts.

### Route surfaces

Audit route families, not only home pages:

- Global: `/`, `/overlays/dashboards`, `/overlays/streaming`, `/overlays/combo-1`, `/overlays/combo-2`, `/dev`.
- Shared game routes: `/:gameid`, `/:gameid/analyse`, `/:gameid/cars`, `/:gameid/chats`, `/:gameid/compare`, `/:gameid/sessions`, `/:gameid/tracks`, `/:gameid/tracks/:trackOrdinal/info`, and each track detail tab.
- Capability-gated shared routes: `/:gameid/driver` and `/:gameid/experiments`. Support is defined in `packages/client-platform/src/routes/game-routes.ts`; see [game feature coverage](../reference/game-feature-coverage.md).
- Live surfaces: `/live` for Driver dashboards and `/live/pit` for Forza Motorsport/iRacing Pit Crew; detected telemetry selects dashboard game.
- Explicit raw/setup surfaces: `/fm23/raw`, `/fm23/setups` (catalog/new/edit/import and car ordinal); `/f125/raw`, `/f125/setups`, `/f125/tunes`; `/acc/raw`, `/acc/setups` (new/edit/import); `/ac-evo/raw`, `/ac-evo/setups` (new/edit/import); `/iracing/raw`.
- Route reachability checks must include navigation into and back out of each family. A page that renders shell only is not functional coverage.

### Seeded game matrix

`packages/e2e-support/src/support/seeded/cases.ts` is canonical. Every entry uses real seeded rows, not hand-written response mocks:

| Game | game id | track ordinal | track | Purpose |
| --- | --- | ---: | --- | --- |
| Forza Motorsport 2023 | `fm-2023` | 5 | Road America | shared routes, FM live/raw/setup paths |
| F1 2025 | `f1-2025` | 19 | Autodromo Hermanos Rodriguez | F1 live/raw/setup/tune paths |
| Assetto Corsa Competizione | `acc` | 2 | Brands Hatch | shared routes, ACC setup/raw/live paths |
| Assetto Corsa Evo | `ac-evo` | 2 | Brands Hatch | shared routes, AC Evo setup/raw paths |
| iRacing | `iracing` | 18 | Road America | shared routes, iRacing live/raw paths |

For each case, functional tests should open game home, sessions, tracks, track detail, cars, analyse, compare, chats, raw telemetry, and applicable Driver, Experiments, Setups, and Live routes. Mark a route unsupported only when `packages/client-platform/src/routes/game-routes.ts` or a dedicated route contract says so. Distinguish unavailable fixture data from unsupported product behavior.

### Functional coverage inventory

`apps/e2e/tests/seeded/routes/health.spec.ts` proves listed game routes render against real seeded state, fit workspace, and avoid route errors. The landing, dashboard catalogue, cars and driver specs run the same check (`assertHealthySeededRoute`) on the routes they already open: `/`, `/overlays/dashboards`, both combo pages, and each game's landing, cars and driver page. Route health is not interaction coverage. Current browser contract and remaining behavior:

| Surface | Games | Automated now | Fixture or external limit |
| --- | --- | --- | --- |
| Onboarding, home, settings | all | Fresh-install wizard; game/sidebar/mobile navigation; period filters; recent-lap navigation; settings persistence, reset, language, units, connection, wheel, sound, storage, AI, developer, diagnostics, updates, and responsive overlays | Update installation and configured external AI providers remain environment-dependent |
| Game landing | all | Populated and empty cards, primary navigation, responsive layout, and route-state checks | None in committed scope |
| Live dashboard | all | Committed replay changes declared dynamic channels, preserves static labels, exercises driver/pit routes, and verifies disconnect/reconnect for every supported live adapter | Transition-only channels still require recordings containing those events |
| Sessions and recap | all | Recorded/Imported tabs, search, pagination, recap, notes, ZIP export, compare/analyse navigation, context validity action, delete cancel/success, loading/error/true-empty states, and cleanup-safe disposable imports | MoTeC import remains skipped because repository has no committed `.ld` fixture |
| Analyse | all | Lap/track/car selection, playback speeds and cursor/keyboard changes, charts, panels, layout, notes, CSV/bin import/export, AI state, telemetry capability differences, error states, and cleanup-safe actions | FM no-telemetry empty-lap case remains skipped because seed has no lap matching that condition |
| Compare | all | Distinct traces and deltas, synchronized cursor/controls, segment identity, layout/map controls, AI state, same-lap rejection, responsive fit, reload/cache behavior, and deterministic failure recovery | The iRacing case checks the workspace only; the track Compare round trip opens its 3D scene |
| Driver | FM, F1, ACC, AC Evo | Deterministic API/UI totals, period filters, charts, metrics, populated/no-data/error states, and lap navigation | Configured provider run/retry remains external |
| Experiments | F1, ACC, AC Evo | Create/focus/import, version graph, comparison, test laps, live dashboard, review, history, undo/archive/delete, cleanup recovery, and unsupported routing for FM/iRacing | None in committed scope |
| Chats | all | Conversation selection, new/delete flows, empty/loading/error states, prompt submission, streamed response handling, Analyse/Compare/Tune context, and unsupported AI configuration | Response quality with paid providers remains opt-in |
| Tracks and track detail | all | Search, sorting, map controls, detail/tab navigation, geometry/capability routes, sector/segment controls, lap actions, imports, guide/setup links, no-data/error states, and cleanup | Transition-rich lap evidence remains recording-dependent |
| Cars | all | Every game catalog, search/category filters, detail navigation, table/grid modes, compare controls, setup links, empty states, keyboard/accessible selection, and unsupported routes | External model/image availability is not semantic coverage |
| Setups/tunes | FM, F1, ACC, AC Evo | Source/author/track/car filters, pagination, create/edit/import/validation, clone/duplicate/delete/refresh, persisted state, F1 and ACC workflows, and honest unsupported CRUD controls | AC Evo native setup inspection is unavailable |
| Raw telemetry | all | Catalog metadata, populated/unsupported/static/event categories, provenance, replay-driven changes, and AC Evo parsed/fields/verify/hex inspection | Event fields stay fixture-limited when recording contains no transition |
| Dash catalogue/combinations | global | Loading/error/no-data states, both combo routes, dashboard selection, persisted layout, responsive fit, replay-driven values, disconnect state, and route navigation | FM combo-2 completed-lap pace values remain fixture-limited by bounded replay |
| Dev tools | global | Recording list/viewer, AC Evo parsed/fields/verify/hex tabs, replay scrubber, disconnect isolation, invalid/empty responses, dump import, and cleanup | Native provider status is reported honestly when game process is absent |

## Same-lap dynamic field contract (235 source checks)

Recorded catalog tests apply **235 game-specific dynamic packet-field contracts to one representative lap at a time**. They run committed captures through production parsers and retain game/lap identity while measuring each required range. Browser coverage is narrower: seeded live-channel coverage currently checks Speed, RPM, Gear, Throttle, Brake, and Steer at start/middle/end for each game. Do not describe those 30 browser field contracts as full catalog presentation coverage.

Classify each value explicitly:

- **Dynamic:** continuous motion/input value expected to vary within selected lap. Source test must report observed and required range.
- **Static:** metadata stable for session/lap, such as game, car, track, units, and session identity.
- **Event:** lap/session events or transitions, such as pit, sector, flags, compounds, and timing boundaries. Assert event ordering and lap ownership.
- **Unsupported:** adapter cannot provide field. Expected result is explicit `Unavailable`/null presentation according to catalog contract; it is not a parser failure.
- **Fixture-limited:** adapter supports field, but committed fixture does not contain enough packets/events to prove it. Report fixture limitation; do not relabel as unsupported.

Pass criteria for source dynamics: all 235 contracts meet their same-lap range without accepting `undefined`, neighboring-lap data, or placeholder values. Pass criteria for browser presentation remains separate: each applicable catalog value renders with correct value, unit, source classification, and unsupported/static/event state.

### Values that should not change every lap

| Value class | Why | Required assertion |
| --- | --- | --- |
| Car, class, PI, drivetrain, cylinders, car/track ordinals | Identity/configuration, not motion | Stable within session/lap and correct for selected record |
| Engine idle/max RPM, tyre compound, setup values | Vehicle/setup configuration | Stable until configuration event |
| Session type, total-lap count, session identity | Session metadata | Stable until session transition |
| Lap number, sector, pit state, flags, penalties, DRS/ERS availability, damage | Event/state driven | Assert only with fixture containing transition; verify ordering and lap ownership |
| Optional cold tyre pressure | Snapshot/setup source for adapters that do not stream pressure | Assert source/provenance and freshness, not unconditional range |
| Unsupported adapter channels | Source cannot provide value | Render `Unavailable`; never present fabricated zero as live telemetry |

### Known committed-fixture limits

- ACC and AC Evo tyre-wear samples remain `0` in current native fixtures. Capture wear-enabled laps before requiring degradation.
- F1 tyre pressures are static inside representative lap. Treat as setup/static until a fixture proves an in-lap pressure transition.
- iRacing tyre temperature/health are pit snapshots and pressure is a cold/static source, not continuous live data.
- iRacing suspension fixture is short; it cannot prove continuous shock-travel UI behavior. Capture a complete lap with bumps/kerb load.
- Pit, sector, flag, compound, damage, DRS, and ERS checks require fixtures containing relevant transitions. Absence of transition is fixture-limited, not a pass.

- The bounded FM dashboard replay does not create completed sector-best history for combo 2. `Lap time`, `Optimum`, `Average`, `Best`, and pace values therefore remain fixture-limited; the browser assertion requires the explicit no-completed-laps state rather than fabricated estimates.
- Repository has no MoTeC `.ld` fixture and no FM lap without telemetry. Those two import/empty-state checks remain conditionally skipped.

## Executable workflows

Commands below are owner-neutral. Run from repository root unless noted.
Before browser execution, validate suite-only TypeScript from `apps/e2e/`:

```sh
cd playwright && bun run typecheck
```


### Functional E2E gate

Canonical PR-equivalent dev-server gate:

```sh
bun install
E2E_SERVER_MODE=dev bun run test:e2e
```

PowerShell:

```powershell
$env:E2E_SERVER_MODE='dev'; bun run test:e2e
```

Build & Test selects verification jobs once, before runner allocation. It uses
the PR base and head to select browser projects from Turbo task inputs. The
compiled jobs run Playwright directly, without caching results. Fresh install,
tunes, and unseeded tunes run independently. Selected seeded projects keep the
existing seven shard indices and share one seed artifact. The WebGPU job keeps
its existing runner eligibility. All seeded jobs share the database that `seed-database` prepares. `record-demo`
remains outside the default gate.

`race-strategy` runs as several rows, such as `race-strategy-1-of-3`. The planner balances its spec files by the
times in `packages/tooling/ci/e2e-spec-timings.json`. A spec without a recorded time still runs in exactly one part.

| CI invocation | `PW_SERVER_SET` | Playwright project(s) | Test boundary |
| --- | --- | --- | --- |
| Compiled E2E | `all` | All configured projects, including `tracks-catalogue`, `cars-catalogue`, and `race-strategy` | All functional, responsive, and Chromium device projects |
Manual dispatch and standalone reusable verification default to full coverage
for their eligible jobs. Manual affected mode requires distinct, resolvable
refs with common history and a head matching the checkout. Untrusted ranges
or incomplete ownership select full coverage with a diagnostic. An invalid
Playwright inventory fails planning. Main-branch ordinary suites remain full;
lint and typecheck still use the push range when available. See
[`packages/tooling/README.md`](../../packages/tooling/README.md) for local ordinary suite selection.

Inspect browser and visual selection without building or seeding:

```sh
bun packages/tooling/ci/affected-verification.ts --mode full
bun packages/tooling/ci/affected-verification.ts --mode affected --base <base-ref> --head <head-ref>
```

The selector writes one JSON object to stdout and diagnostics to stderr. The
plan includes the comparison refs, job and shard selections, required
artifacts, and expected job results. It maps Turbo task IDs to jobs, not paths
to jobs. Deleted inputs use the merge-base inventory. A move includes both
the previous and current consumers, or falls back to full when either
inventory is untrustworthy. Changes limited to unconsumed Markdown under
`docs/` can select no build, desktop, browser, or visual jobs. A push to `main`
runs everything except the desktop jobs, which run only when the push changes
the desktop app or its build inputs.

The visual comparison job combines only the selected responsive or Storybook
artifacts and checks their PR and base commit. Neither selected means no
publication. The `CI result` check rejects failed, cancelled, or
unexpectedly skipped selected jobs. Local selection does not prove runner
allocation, artifact publication, or hardware rendering.

New `.spec.ts` files matching an existing `testMatch` pattern are included
automatically. Adding a Playwright project or changing its boundary also requires
updating the selector inventory and its impact tasks. The reusable job runs
`bunx playwright test --list` first and fails if its project selection discovers
zero tests.

The reusable `.github/workflows/playwright.yml` accepts project flags, server
mode, server set, runner, optional per-platform prebuilt `dist` artifact (`dist-artifact-prefix` plus `dist-platforms`; rows on an uncovered OS/arch build locally), and result artifact name.
Both PR and release lanes upload `apps/e2e/test-results/` and
`apps/e2e/screenshots/` with `if: always()`.

Diagnose only seeded behavior with:

```sh
cd playwright && E2E_SERVER_MODE=dev PW_SERVER_SET=seeded bunx playwright test --project=seeded-analyse -g "Forza Motorsport 2023"
```

Compiled-server lane uses `dist/raceiq.exe` on Windows (`dist/raceiq` elsewhere).
Build first, leave `E2E_SERVER_MODE` unset or set it to `compiled`, and select
`PW_SERVER_SET=fresh`, `tunes`, or `seeded` when isolating one shared server.
Use `PW_SERVER_SET=isolated` for scenarios that own their app processes, such as
race strategy; it starts no shared servers. Harnesses set `RACEIQ_E2E=1` so
fixture import/replay routes stay unavailable in normal production.

Seeded runtime data defaults under ignored `apps/e2e/test-results/test-data-seeded`;
launchers wipe it before each run. Never point seeded E2E at tracked fixtures or
user data. Tests use recording fixtures plus production parser/import paths
and must restore any note/import/delete mutation in `finally`.

### Which browser projects a change selects

Every Playwright project has a Turbo impact task (`browser:<project>:impact`, or `@raceiq/<package>#e2e:impact` for feature packages), except `session-analyse`. That feature imports everything it uses, so its `test:e2e` task and the package graph select it, with no hand-written inputs apart from the seeded server (`browser:seed:impact`). Its `test:e2e` task must not depend on the app build, because every app change would then select it. CI and `bun run test:e2e --affected` both select projects from those tasks, so a source edit runs only the projects that exercise it.

| Impact task | Inputs | Selects |
| --- | --- | --- |
| `browser:runtime:impact` | Playwright config/support, build scripts, Vite config, app shell (`main.tsx`, root and game layout routes, router/styles), backend boot/runtime and every backend module not owned by an area, `packages/backend-core/`, `packages/shared/`, and the shared workspace packages | every project |
| `browser:ui-shared:impact` | `apps/client/src/**` not owned by an area (shared components, replay/session hosts), `packages/client-ui`, `packages/client-platform`, `sessions-page` UI/contracts | every UI project |
| `browser:area-{replay,home,live,setups,experiments,tracks,cars}:impact` | Routes, components and backend route modules only that area renders | projects that visit the area |
| `browser:seed:impact` | Seeded-database fixtures and importers | every seeded project and `tunes` |

Residual set that still selects everything: runtime inputs, shared UI inputs, `packages/e2e-support/**`, and any new client or backend file that no area claims. When ownership is unclear, keep the file in the shared set. Area-owned globs are listed in `apps/e2e/turbo.json`; a tooling test fails if an area glob matches no file.

CI plans browser runners from the times per spec file in `packages/tooling/ci/e2e-spec-timings.json`; a weekly workflow proposes new times. Each feature (or part of a long one) runs as its own Playwright process with its own server and database, and `CI result` reports each by name. A file without a recorded time counts as the median of its feature and still runs. Pushes to `main` run every feature; a failing run opens or updates one issue with the failed features and the commits since the last pass.

For local runs, `bun run test:e2e --affected` compares the working tree (tracked edits and untracked files) with the merge base of the default branch, runs the selected projects, and stores a pass receipt per project keyed by its impact task hash under `.turbo/e2e-receipts/`. A later `--affected` run skips projects whose hash already has a receipt; `--force` ignores receipts and plain `bun run test:e2e` runs everything. Receipts are never used in CI.

### Feature-owned catalogue E2Es

Tracks and cars specs live in `packages/{tracks,cars}-catalogue/test/e2e/`, with one corresponding Playwright project each. Central configuration retains their seeded setup dependency and single-worker stateful flows. Race-strategy specs and native-recording helpers live in `packages/race-strategy/test/e2e/`; each scenario owns complete compiled-app processes, disposable data, dynamic ports, restarts, and failure injection. Full browser runs include all three projects.

Run the complete feature-owned compiled-app suites from the repository root:
The Cars project also owns the Le Mans Ultimate catalogue journey. The `game-lmu` project retains the LMU recording policy, import, analysis and replay journeys. Its impact task follows those sources and shared boot, fixture, and database inputs rather than the whole client and backend workspaces.
Run both real compiled-app suites from the repository root:

```sh
bunx turbo run test:e2e --filter=@raceiq/tracks-catalogue --filter=@raceiq/cars-catalogue --filter=@raceiq/race-strategy
```

The shared application build runs once. Package scripts invoke the existing Playwright CLI directly and isolate data, ports and result output. Do not point another running app at a feature's data directory while its task resets that directory.

Inspect affected impact and execution tasks without starting servers:

```sh
bun scripts/test/run-turbo.ts e2e:impact test:e2e --affected --filter='@raceiq/*-catalogue' --filter=@raceiq/race-strategy --dry=json
```

Turbo uses package defaults and inherited root inputs, not manually maintained feature file lists. A feature-only UI/server/spec edit selects its owner; genuine shared dependencies select their consumers. The wrapper preserves full coverage for unavailable SCM history, failed changed-file classification, and paths outside declared workspace ownership, including untracked inputs and deletions. Invalid explicit SCM references fail; valid shallow history without a merge base falls back conservatively. Build prerequisites do not by themselves select unrelated feature E2Es. See the [feature package pattern](../architecture/feature-packages.md), catalogue verification, and [race-strategy contract](../plans/race-strategy-contract.md).

These commands do not replace the broad existing CI matrix. Local selection evidence does not establish that GitHub provisioned fewer jobs.


CI reality: non-draft pull requests and release/manual workflows each invoke
one compiled Playwright job with `raceiq-dist-windows`. Local workflow
inspection confirms project selection and artifact paths, but only an observed
GitHub run confirms runner behavior. Mobile/tablet projects use real Playwright
touch/user-agent emulation in Chromium; they are not physical-device tests.

### Release database upgrade regression

`apps/backend/test/recording/database-upgrade.test.ts` belongs to the existing recording
E2E collection. Run only this scenario with:

```sh
bun test apps/backend/test/recording/database-upgrade.test.ts
```

The test selects the highest locally available stable `vX.Y.Z` tag, installs
its frozen dependencies in temporary storage, and uses that release's `db:seed`
with the Tourist recording. Current working-branch server then opens the same
database and captures. Stale lap times and layout are deliberately set before
startup while existing detector markers remain filled. The test does not call
reprocessing directly: normal server startup must trigger reconciliation.
Assertions require native Tourist layout and valid finish times 398.781 s and
401.277 s, with no stale lap times left afterward.

Fetch release tags before running. Requires Git, `tar`, Bun, and access to release
dependencies. Release installation is isolated from current workspace links;
only temporary databases are upgraded. Working data and checkout stay intact.

### Recorded same-lap telemetry contract

Owner runners allocate isolated test storage and ignore inherited production
`DATA_DIR`. The same command works in POSIX shells and PowerShell:

```sh
bun run test:recording
```

CI runs this suite on every push to `main` (job `test (recordings)`), not on pull requests.

Owners run in parallel. Default concurrency is `min(4, cpus / 4)` locally and `2` when `CI` is set; override with `RACEIQ_E2E_RECORDINGS_CONCURRENCY=<n>` or an explicit `--concurrency=<n>`. Files inside one owner still run serially.

For one simulator, use its owner task without cache reuse:

```sh
bun packages/tooling/test/run-turbo.ts test:recording --filter=@raceiq/game-acc --force
```

Failures must report game, recording, selected lap segment, semantic or packet field, observed range, and required range.

### Responsive app screenshots

```sh
cd apps/e2e && E2E_SERVER_MODE=dev PW_SCREENSHOT_ONLY=1 PW_SEED_SCREENSHOTS=1 bunx playwright test --config=responsive-screenshots.config.ts
```

Specs live in `apps/e2e/ui-screenshots/`, separate from E2E `tests/`. Cases are listed in `packages/e2e-support/src/support/responsive/cases.ts`. Artifacts land under `apps/e2e/screenshots/mobile/` (gitignored). Review layout at phone, tablet boundary, and desktop cases. Treat output as visual evidence only.

### Storybook snapshots

```sh
cd client
bun run snapshot:test
```

Generated snapshot PNGs are gitignored. Pull-request CI renders the base and PR revisions on the same runner, compares those outputs directly, and publishes visual differences as review warnings.
Snapshot tests intercept `/api/*` with explicit offline fixtures; unexpected requests fail instead of reaching a live backend. Add fixture responses when new stories depend on API data.

Snapshots cover reusable primitives and dashboard stories. They do not cover route data or native adapter semantics.

### Native recording and playback

Capture with game-specific commands, drive one complete lap plus required events, then stop with `Ctrl+C` so final frame flushes:

```sh
bun run dev:dump:fm
bun run dev:dump:f1
bun run dev:dump:acc
bun run dev:dump:ac-evo
bun run dev:dump:iracing
```

Dump mode writes `.riqdump` files: the processed frames plus the game's raw output 1:1 (raw capture is dump-only; production processing is unchanged). Convert a dump into a recording fixture:

```sh
bun run fixtures:create path/to/acc-2026-12-10T12-00-00-000Z.riqdump [--name <fixture-name>] [--game <gameId>]
```

This writes `packages/test-fixtures/artifacts/sessions/<name>/fixture.json` (index version 3) and the gzipped dump, split into 64 MiB parts, and proves the fixture restores byte-for-byte. Legacy `.bin`/`.bin.gz` dumps convert the same way, and existing version 2 fixtures keep working. Add the new `fixture.json` to `FIXTURES` in `packages/test-support/src/data/seed-db-options.ts` when it should seed the demo database. `bun run fixtures:raw` materializes every fixture's raw dump.

Replay through existing parser/lap assertions and retain game id in filename. Native ACC, AC Evo, and iRacing capture requires Windows game process, telemetry source, and permissions; F1/FM require their UDP source. A missing source is capture-blocked, not a passing unsupported check.

## Remaining checklist

### Automated

- [x] Verify 235 native five-game same-lap dynamic contracts: 5 tests, 294 assertions, 0 failures on 2026-08-04.
- [x] Verify ACC fuel consumption with `acc-2026-04-10T02-59-28-972Z.bin.gz`: fuel falls from `59.6086` to `57.4575` litres during the first valid lap and continues falling through three valid laps.
- [x] Keep full dev-server `seeded-e2e` route and interaction project green: 169 passed and 3 explicit fixture-conditional skips on 2026-08-04.
- [x] Run compiled Windows parity against `dist/raceiq.exe`: `fresh-install` 34 passed and `tunes` 7 passed on 2026-08-04.
- [x] Cover catalog-driven units, provenance, static/event categories, unsupported values, and replay-driven dynamic values across all supported games.
- [x] Cover Settings, navigation, Chats, Sessions, Analyse, Compare, Tracks, Cars, Setups, Experiments, Raw, Dash, and Dev interactions listed in the matrix.
- [x] Run responsive screenshot registry: 97/97 phone, tablet-boundary, desktop, and interaction captures passed on 2026-08-04.
- [x] Run Chromium device emulation: Pixel 7 and iPad (gen 7) owned cases passed; cross-project copies skipped by ownership as designed.
- [x] Keep telemetry catalog generated artifacts and hard-coded inventory counts current.
- [x] Validate single reusable workflow invocation, explicit project selection, and unconditional result/screenshot artifact upload.

### Cannot confirm locally — physical fixture capture

Unchecked items below are fixture-blocked, not passes and not unsupported product behavior:

- [ ] **ACC and AC Evo tyre wear:** current native fixtures remain at `0`. Capture wear-enabled sessions long enough to produce measurable degradation.
- [ ] **F1 tyre pressure movement:** current representative lap contains static pressures. Keep pressure classified as setup/static unless a new authoritative fixture proves an in-lap transition.
- [ ] **iRacing tyre transitions:** temperature and health are pit snapshots; pressure is a cold/static source. Capture a pit stop with refreshed tyre data before asserting transitions.
- [ ] **iRacing suspension movement:** current fixture is too short to prove continuous shock travel. Capture a complete lap with bumps and kerb loading.
- [ ] **Event/state transitions:** capture sessions containing pit entry/exit, sector changes, flags, compound changes, damage, penalties, and DRS/ERS transitions before asserting those states.
- [ ] Preserve source settings, game version, car, track, session type, timestamps, and capture conditions for every replacement fixture.
- [ ] Re-import every new recording and confirm game, car, track, packet count, lap count, selected lap identity, and same-lap field results.

### Cannot confirm locally — external CI and devices

- [ ] Observe seeded functional, responsive screenshot, and emulated-device suites pass in CI's pinned browser environment; local success does not confirm CI behavior.
- [ ] Add and run a Windows/native capture lane for ACC, AC Evo, and iRacing; retain a UDP capture lane for F1 and FM.
- [ ] Exercise critical touch flows on physical phone/tablet hardware; Playwright device emulation does not prove OS/browser integration.

### Not applicable

- [x] Screenshots cannot certify telemetry semantics; no screenshot-only completion claim.
- [x] Storybook cannot certify route integration or native adapter behavior.
- [x] Unsupported fields do not require fabricated fixture data; they require explicit unsupported presentation.
- [x] Native capture is not required for a field already proven by authoritative committed replay fixture; record fixture provenance instead.

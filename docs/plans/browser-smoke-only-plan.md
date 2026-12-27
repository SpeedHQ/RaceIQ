# Browser tests become smoke tests only

Status: approved, in progress. Every browser test has a line in the [checklists](#checklists), ticked when it is moved, covered, dropped or kept.

## Problem

RaceIQ has 461 browser tests that take about 68 minutes of runner time. Most of them check one detail: a calculation, an error message, a saved setting or a combination of options. They are slow to run, slow to write and fail for reasons that have nothing to do with the detail they check.

The [test tier guide](../contributing/tests.md#browser-tests-are-smoke-tests) now says that a browser test covers only the happy path of one main user journey. This plan brings the existing tests in line with it.

## Outcome

|Where today's 461 browser tests go|Tests|Browser time today|
|---|---|---|
|Stay as happy-path smoke tests|19|3.7 min|
|Server startup checks, stay|2|0.1 min|
|Become unit tests|239|28.7 min|
|Become integration tests|52|12.5 min|
|Deleted, after a cheaper test covers what they add|109|16.8 min|
|Only a browser can catch|40|6.2 min|

Times are estimates: the measured time of each spec file, split evenly over its tests. Browser time falls from about 68 to about 4 minutes. The integration tests keep most of their cost, because they still feed in real recordings. The ten journeys of the compiled smoke suite in `apps/e2e/tests/smoke` are not counted and stay.

The [audit](browser-smoke-only-audit.md) says for every spec file where its tests go, which function or component to test, and what the covering test still lacks.

## Scope

In scope: every Playwright spec under `apps/e2e/tests` and `packages/*/test/e2e`, the unit and integration tests that replace them, and moving logic out of components when a unit test cannot reach it.

Out of scope: new product behavior, the responsive screenshot suite, the compiled smoke suite and the opt-in benchmarks.

The voice chat tests were added to the scope later, by request. One journey with the real speech models stays and is run by hand: `apps/e2e/voice-chat/spoken-question.spec.ts`.

## The journeys that stay

|Journey|Test today|
|---|---|
|Generate a race plan, change it with the strategist, save and reopen it|`packages/race-strategy/test/e2e/race-strategist.spec.ts:81`|
|Plan while driving and see it live|`packages/race-strategy/test/e2e/live-quick-plan.spec.ts:7`|
|Review stints in the debrief|`packages/race-strategy/test/e2e/stint-strategy.spec.ts:47`|
|Live packets reach the overlay widgets|`packages/overlays/test/e2e/overlay-widgets.spec.ts:84`|
|Edit, save and reload an overlay layout, with one drag|`packages/overlays/test/e2e/overlay-layout.spec.ts:52`|
|Create an experiment, import laps and review it|`packages/setups/test/e2e/f1-lifecycle.spec.ts:7`|
|Replay and compare an LMU opponent|`packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:631`|
|Watch two laps in 3D, with a check that the view is not blank|`packages/lap-replay/test/e2e/compare/spectate.spec.ts:33`, one game|
|Review a session and open its replay|`packages/session-analyse/test/e2e/group-review.spec.ts:419`|
|Delete a session|`packages/sessions-page/test/e2e/lifecycle.spec.ts:8`|
|Ask the Race Engineer and get an answer|`race-engineer-answers.spec.ts:93`, one question|
|Every F1 page opens without errors|`routes/health.spec.ts:33`|
|Create, edit and delete a setup|`tunes/ac-evo.spec.ts:16`|
|Telemetry reaches a dash|`dash/replay.spec.ts:12`|
|Start an experiment|`tunes/experiments.spec.ts:5`|
|A chat reply streams in|`chats/streamed-setup.spec.ts:6`|
|Find a track and open it|`packages/tracks-catalogue/test/e2e/tracks.spec.ts:127`, one game|
|Browse the cars|`packages/cars-catalogue/test/e2e/cars.spec.ts:48`, one game|
|See the driver profile|`driver/profile.spec.ts:11`, one game|

Specs without a package are under `apps/e2e/tests/seeded`, except `tunes/`, which is under `apps/e2e/tests`.

## Decisions

|#|Decision|
|---|---|
|D1|`@raceiq/test-dom` lets unit tests render a component, click and type. It is its own package so that backend changes do not rerun UI tests|
|D2|The 40 tests of things only a browser can show are deleted. Two of their checks move into kept journeys: the 3D view is not blank, and dragging an overlay widget works. RaceIQ then has no automatic check for phone layout overflow, chart zoom, blocked audio playback and drawing speed|

## Acceptance criteria

|ID|Criterion|
|---|---|
|AC1|Only the journeys listed above and the two startup checks are left in the browser suites|
|AC2|Every deleted browser test names its replacement in the pull request: a new test, a covering test, or a check dropped under D2|
|AC3|Every new regression test failed once while the behavior it protects was deliberately broken. The pull request says which break was used|
|AC4|Unit tests keep the limits of the tier guide: 1 second per file, 90 seconds in total, no server, database or file writes|
|AC5|Browser tests take at most 6 minutes of runner time in total, measured in CI after the last step|
|AC6|`bun run test:shards` fails when someone adds a browser test that is not in the list of journeys|
|AC7|Moving logic out of a component changes nothing a driver can see|
|AC8|No test is skipped, retried or given a longer time limit to make a step pass|
|AC9|Each new test lives in the package that owns the code it checks, wherever the browser test was|
|AC10|Every browser test that existed before the migration has a ticked checklist line that names its result|

## Edge cases

|ID|Case|How it is handled|Criteria|
|---|---|---|---|
|E1|A test marked as covered checks more than the test that covers it|Add the missing check from the audit's "lacks" notes first, then delete|AC2, AC3|
|E2|One browser test checks several things of different tiers|Split it. Each part gets its own row in the pull request|AC2|
|E3|The unit test passes, but the page never uses the tested function|The function is called from the component in the same change, and the journey through that page still passes|AC7|
|E4|A replacement still feeds a whole session through a server|It is not finished. Give the test only the values it needs, or record in the pull request why real parts must be connected|AC4, AC5|
|E5|A test guards against losing a driver's work, such as the unsaved changes prompt or a failed save|Never deleted as merely covered. The decision when to prompt gets a unit test, and the journey through that page leaves with unsaved changes once|AC2, AC3|
|E6|Another pull request adds or changes a browser test during the migration|The step rebases and classifies it by the same rule. After step 0 the check in AC6 rejects additions|AC1, AC6|
|E7|#593 adds dock and saved workspace specs that the audit did not see|They get checklist lines before wave 2 starts|AC1|
|E8|A test runs once per game|The rule gets a unit test per game that differs. The journey runs for one game|AC1, AC2|
|E9|A helper, fixture or CI entry is no longer used|Deleted in the same step. Turbo's selection and the test shard check must stay green|AC6|

## Steps

Step 0 comes first: the DOM package, the list of journeys and its check. The tests are then split into twelve groups with one owner each. Groups in a wave run at the same time, and each wave is one pull request. Shared files (`packages/e2e-support`, `apps/e2e/config`, the CI plan and the browser timings) belong to the coordinator.

### Checklists

|Wave|Group|Specs|
|---|---|---|
|1|[Strategy planner](browser-smoke-only/StrategyPlanner.md)|Race plan, optimizer, strategy settings, strategist|
|1|[Live strategy](browser-smoke-only/StrategyLive.md)|Stints, live strategy, fuel units, tire thresholds, backfill|
|1|[Overlays](browser-smoke-only/Overlays.md)|Overlays|
|1|[Settings, setups, tunes](browser-smoke-only/SettingsSetupsTunes.md)|Settings, setups, tunes|
|1|[LMU, cars, tracks](browser-smoke-only/LmuCarsTracks.md)|LMU, car and track catalogues|
|1|[App shell](browser-smoke-only/AppShell.md)|First start, home, driver, landing, routes, recording|
|1|[App tools](browser-smoke-only/AppTools.md)|Chats, dev tools, raw telemetry, live|
|1|[Sessions](browser-smoke-only/Sessions.md)|Session review and session lists|
|2|[Replay dock](browser-smoke-only/ReplayDock.md)|Dock editing, panel layout, phone layout, preferences|
|2|[Replay data](browser-smoke-only/ReplayData.md)|Time loss, progressive loading, corner actions, focus|
|2|[Spectate scene](browser-smoke-only/SpectateScene.md)|3D scene, cars, cameras, field, analytics|
|2|[Analyse pages](browser-smoke-only/AnalysePages.md)|Analyse and Compare pages in the app|
|Later|[Voice chat](browser-smoke-only/VoiceChat.md)|Voice chat and spoken Race Engineer questions|

All groups are done. The last step removed unused helpers and browser projects and put the journeys in one CI job. AC5 is measured in the first CI run of that job.

Within a step, work spec by spec:

1. Read the spec's row in the audit and check it against the current code.
2. Write the replacement tests. Break the behavior on purpose, see them fail, and undo the break.
3. Trim the journey that stays to its happy path.
4. Delete the old tests and what only they used.
5. Tick each test's checklist line with its result.

## Validation

|ID|Scenario|Expected|Covers|
|---|---|---|---|
|S1|Run every browser suite after each wave|All kept journeys pass without retries|AC1, AC7, AC8, E3|
|S2|Run `bun run test:smoke` after each wave|The compiled app passes its journeys|AC7|
|S3|Break each protected behavior once|Its new test fails, and passes again after the undo|AC3, E1, E5|
|S4|Run the unit suite with its time report|Inside the tier limits|AC4, E4|
|S5|Add a dummy browser test that is not a listed journey|`bun run test:shards` fails and names the file|AC6, E6|
|S6|Compare the browser tests before the migration with the checklists, and open each named replacement|Every test has a ticked line, and its replacement exists in the owning package|AC2, AC9, AC10, E2, E8|
|S7|Read the browser job times of a full CI run after the last step|At most 6 minutes in total|AC5|

A wave is complete when S1 to S4 and S6 have passed for it. Results are recorded in its pull request.

## Risks

- **Less proof that parts fit together.** Unit tests do not notice a button that is no longer connected. The journeys and the compiled smoke suite cover the main paths; other connections lose their automatic check.
- **Moving logic can break the app.** Moves are separate commits that change no behavior, and S1 runs after each step.
- **Merge conflicts.** Groups are split by package, and each wave is merged as soon as it is green.

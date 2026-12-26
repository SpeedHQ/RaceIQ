# Faster iteration: test tiers, CI critical path and test audit

Status: approved. Every code step that does not wait for the calendar or a decision is on `main`. [What is measured and what is open](#state-on-2026-12-25) is listed below the criteria.

Decision record: [ADR 0030](../adr/0030-test-tiers-and-ci-layout.md) holds the rules that stay after this plan.

This document holds the evidence, the design and the criteria. The [implementation steps](test-iteration-speed-steps.md) hold the exact files, tasks, checks and rollback for each step, and their order.

This changes tests, CI and which workspace some product code lives in. There is no UI or backend behavior change, so no shared contract is needed. This plan builds on the [affected selection plan](turbo-affected-coupling-plan.md) and takes over its unfinished phase A2 (see W5).

## Outcome

- Median pull request run finishes in 25 minutes or less, down from 44.5.
- Unit, static and smoke failures are reported within 8 minutes.
- `main` is green, and a red check blocks merging.
- Every test file belongs to exactly one tier, and every tier runs somewhere in CI.
- No test is removed without proof that another test catches the same fault.

## Evidence

Measured on 2026-12-23 from the last 100 Build & Test runs (from 2026-12-20) and the job logs of 148 of their jobs. Per-file times are medians of summed test durations, so they exclude import and preload time.

### Where the time goes

|Measure|Value|
|---|---|
|PR run, median / p90|44.5 / 86.6 min|
|PR runs that finished red|42 of 59|
|Runner minutes per PR run, median|159|
|First E2E job is created after, median|22 min|
|`race-strategy` E2E row, median|23.2 min|
|Slowest other E2E row, median|11.8 min|
|Integration job, median|12.2 min|
|Unit / static / tooling jobs, median|2.9 / 3.0 / 2.4 min|

The critical path is integration, then E2E. The unit suite is not the bottleneck: its 433 files take 65 s of test time.

### Findings

1. **CI gives no trustworthy signal.** None of the last 40 `main` runs passed: 30 failed and 10 were cancelled. In all 13 sampled `main` tooling jobs, the same three tests in `packages/tooling/test/selection/integration/affected-selection.test.ts` fail. They pass on pull requests. Reproduced locally: with push-event variables set, exactly these three fail; without them, all ten tests in the file pass. The nested Turborepo inherits the `GITHUB_*` variables.
2. **Red checks do not block merges.** The active ruleset has an empty `required_status_checks` list.
3. **57 client test files never run in CI.** `apps/client/test` has no suite manifest, and none of its files appear in any sampled log. A local run on Windows gave 333 passes and 9 failures in 3.2 s.
4. **E2E rows do not match features.** `race-strategy` runs 80 tests on one worker for 18.6 minutes, while 15 other projects are mixed across up to six `seeded-shard-N` rows. A red shard does not say which feature broke, and features in a shard share one database.
5. **E2E waits for integration.** Both `playwright-e2e` and `visual-regression` need every test suite to pass first.
6. **Three files are 41% of integration time.** They replay whole recordings:

   |File|Seconds|
   |---|---|
   |`routes/engineer-recording-presets.test.ts`|214|
   |`live-engineer/callout-baselines.test.ts`|151|
   |`live-engineer/multi-game-callouts-replay.test.ts`|129|

   The first two iterate the same `ENGINEER_REPLAY_PRESETS` list. The first replays most presets twice, once per route; Forza four times and F1 once.
7. **More processes per runner is risky.** With 4 shards, 4 of 11 sampled integration jobs were killed with exit code 137, which usually means out of memory. With 2 shards, none of 19 were. The other seven 4-shard jobs also failed, but with ordinary test failures that sharding may not have caused. More speed should come from more runners or less work.
8. **File selection rarely narrows backend tests.** Sampled PR jobs selected on average 144 of 147 backend integration files and 168 of 174 unit files. The replay in the affected selection plan predicted 57 and 43. The sample is small and may favor large pull requests.
9. **172 of 319 backend unit and integration files never import `apps/backend/src`.** They test other packages but rerun with the backend.
10. **Every commit runs typecheck, shard checks, unit tests and lint** through the pre-commit hook.
11. **Affected selection almost never skips a feature's E2E.** Of 42 PR runs with E2E, 40 selected all 15 seeded projects and 39 selected `race-strategy`. The seeded features depend on `browser:runtime:impact`, which covers every game package, `backend-core`, `shared` and most backend source. Almost any product change therefore selects them all.
12. **E2E shard timings are stale.** `e2e-project-timings.json` lists `overlays` at 30 s; it now takes 367 s. The seeded projects need 2,193 s in total, which is eight shards at the 300 s target, but the planner stops at six.
13. **Much of the selection is listed by hand.** The `turbo.json` files hold 469 root file patterns and 108 cross-package task links. Of the patterns, 208 steer E2E and visual tests, 252 steer other test and helper tasks, and 9 serve lint, typecheck and build. Another 70 text files list which test belongs to which suite. About 2,000 lines of our own code generate, extend, check or schedule this selection.
14. **Features have dependencies Turborepo cannot see.** This explains part of the E2E lists, not all of the patterns above; many point at fixtures, tooling and config. Feature packages receive buttons, stores, hooks and translations injected by `apps/client/src/features/*-host.tsx`. The `settings` host injects from 37 app modules, `setups` from 39 and `sessions-page` from 34. None of these appear in a `package.json`.
15. **CI never reuses unit or integration results.** The jobs restore a Turbo cache, but only the build and static-check jobs save one, and only on `main`. The sampled logs show 1,332 test-task cache misses and no hits. Each push therefore reruns everything the pull request has changed so far: 86 files at the median, against 11 changed since the previous push.
16. **Another 40 recording test files never run automatically.** They are listed in nine `e2e-files.txt` manifests. Only `native-replay.yml` starts them, by hand and for one of five games at a time. Three of their tests had gone out of date unnoticed. Since step 1.3 they run on `main` in one 14-minute job.

### How strong the evidence is

|Claim|Strength|Why|
|---|---|---|
|Integration then E2E is the slow path; `race-strategy` is the longest row|Strong|Measured in 59 finished PR runs, 41 `race-strategy` jobs|
|Push-event variables break the three `main` tests|Strong|Reproduced locally; the exact variable was not isolated|
|40 recording test files run only by hand|Strong|Read from the workflows and manifests|
|Client tests are missing from CI|Strong|No suite lists them, and no sampled log mentions them|
|Unit and integration results are never reused|Strong|Workflow and logs agree|
|Features receive hidden app dependencies|Strong|Read from the host files|
|A build dependency makes every feature E2E affected|Strong|Turborepo documents that a task is affected when a task it depends on is|
|Client tests have nine failures|Medium|One local run on Windows; Linux may differ|
|Tier candidates|Medium|Pattern scan, not a review of each file|
|Runner minutes and 7-minute runners|Medium|Model: test time plus 145 s per runner. It undercounts today's real use by about 13%|
|File selection rarely narrows backend tests|Medium|18 or fewer jobs per suite, possibly biased to large pull requests|
|Four shards run out of memory|Medium|Four kills in 11 jobs; other causes of failure not separated|
|The package graph is safe for selection|Weak|Only three failures tested it; see W5|
|Savings from removing `backend-core`, `shared` and `telemetry-core` edges|Weak|Simulated upper bound; it assumes the edges can be removed completely|

The E2E figures come from 42 runs on 17 branches between 20 and 23 December, so runs on the same branch are not independent.

## Scope

In scope: test files and manifests, `packages/tooling/test`, `packages/tooling/ci`, Build & Test and Playwright workflows, `lefthook.yml`, contributor docs. W5 also moves product code between workspaces without changing its behavior.

Out of scope: product behavior, new test frameworks, release workflows, AI evals, desktop jobs, larger paid runners.

## W0: make CI trustworthy

This comes first. Reducing tests while `main` is red would hide regressions.

- Remove `GITHUB_*` variables from the fixture's nested Turborepo environment, which fixes the three failing selection tests.
- Triage the nine client failures. Fix the product or the stale assertion; do not skip them.
- Find out whether the E2E specs that failed on several unrelated branches are flaky, and fix them. `stint-strategy.spec.ts` failed on four branches; Compare `channels.spec.ts` and Live `radio-playback.spec.ts` failed on two each.
- Add `apps/client/test` and the 40 recording test files to CI.
- Make `test:shards` fail when any `*.test.ts(x)` or `*.spec.ts` file belongs to no suite.
- Add one aggregate job, `CI result`, that fails if any selected job failed, was cancelled or was unexpectedly skipped. A repository admin then makes it a required check.

## W1: shorten the critical path

### E2E by feature

**A feature is the unit of ownership, selection and reporting. A runner is only a unit of cost.** Large features get their own runners. Small ones share a runner but never a server, database or result. The mixed `seeded-shard-N` rows and the `seeded-imports` project go away.

**Rules**

1. A feature workspace owns its specs in `packages/<feature>/test/e2e` and has a `test:e2e` script. Turborepo decides whether it is affected. The current `e2e:impact` tasks stay until W5 replaces them.
2. Areas without a workspace (Analyse, Compare, Live, Experiments, Home, Routes, Tunes, fresh install) keep their specs in `apps/e2e` and follow the same job rules. This plan does not create workspaces for them.
3. Each runner gets up to about 450 s of work. A feature that needs more is split into parts of itself, such as `race-strategy-1-of-3`.
4. Features and parts share runners up to that limit. The runner's job name lists its features. If only one is selected, it runs alone.
5. Every feature runs as its own Playwright process with its own server, a fresh copy of the seeded database, and its own receipt. One feature failing does not stop the next.
6. `CI result` prints one line per feature: passed, failed, or not selected.
7. Parts and packs are filled by recorded file time, longest first. Playwright's own `--shard` balances by test count, which would not work here.

`seeded-imports` exists because its specs change shared data. They move to their owners: LMU specs to `game-lmu`, `core-flow` to Analyse, `server-import` to Live, and `storage` to `settings`. Within a feature they run last, one at a time.

**Resulting runners when everything is selected**

Test times are medians from up to eight PR runs.

|Feature|Tests, s|Parts|
|---|---|---|
|`race-strategy`|1,114|3|
|`lap-replay`|605|2|
|`overlays`|367|1|
|`game-lmu`|271|1|
|Analyse|238|1|
|Live|134|1|
|Compare|105|1|
|Home 78, Routes 76, `session-analyse` 74, `tracks-catalogue` 64, `sessions-page` 54, fresh install 48, `settings` 42, `setups` 40, Tunes 35, `cars-catalogue` 26, Experiments 18|555|1 each|
|**Total**|**3,389**|**21 parts on 9 runners**|

**Why features share a runner**

A runner spends about 125 s on setup and upload, and each Playwright start adds about 20 s. A runner also waits in the queue for 3.5 min at the median and 8.9 min at p90.

|Structure, everything selected|Runners|Modeled runner minutes|Slowest runner|Failure names the feature|
|---|---|---|---|---|
|Today|10|81|23 min|No|
|One runner per feature or part of 300 s|25|117|7 min|Yes|
|Large alone, small packed to 300 s|16|98|7 min|Yes|
|**Packed to 450 s**|**9**|**82**|**9.6 min**|**Yes**|
|Packed to 600 s|7|78|12 min|Yes|

Nine runners cost about the same as today and end the 23-minute row. Sixteen would finish about 3 min earlier but use more runner time and wait longer in a busy queue.

The model undercounts by about 15%: E2E rows really use about 93 min per full run against 81 modeled. Expect about 95 min in total and 11 min for the slowest runner.

**Why this does not rely on skipping features**

Narrower selection was simulated on the same 42 PR runs, selecting a feature only when a changed file is in its import graph:

- With the 16-runner layout, it would cut modeled runner time from 98 to 73 min on average. Most pull requests are broad: 18 of 42 runs changed shared app, seed or E2E support files, which select everything anyway.
- It would have skipped 4 of the 18 failed feature runs in the sample. Some of those specs also failed on unrelated branches, so they may be flaky.

Imports cannot see that a page calls a backend route over HTTP. The structure must therefore be fast when everything is selected. Skipping comes from Turborepo's package graph once the packages are honest (W5).

**Long features**

**Update: time saved so far**

The A5 history test in `stint-strategy.spec.ts` now drives one lap per session instead of thirty. All times are from local Linux containers with 2 CPUs and 7 GB, the size of a CI runner, not from CI itself.

|What|Before|After|Saved|Kind|Machine load|
|---|---:|---:|---:|---|---|
|A5 test|2.1 min (1 run)|14.0 s (median of 3: 12.8, 14.0, 15.5)|about 112 s|Measured|Before and after ran side by side; 14 unrelated containers were also up|
|A5 test, inside the full original run|108 s|not run|not applicable|Measured|One full run; other load not recorded|
|Whole `race-strategy` run|22.2 min|about 20.6 min|about 1.6 min|Before measured, after **estimated**|Before: one full run, other load not recorded. After: 22.2 min minus (108 s − 14.0 s)|

No full run exists for the final code. The times below predate this change; step 2.3 measures them again before any split.

**Time not saved: faster test telemetry (dropped)**

|What|Before|With fast sending|Result|
|---|---:|---:|---|
|Whole `race-strategy` run, which also included the A5 change|22.2 min, 80 passed|14.0 min, 79 passed and 1 failed|**Not a gain.** Dropped|

The server's live recorder holds at most 1,024 waiting packets. Faster senders overran it or lost laps, and some tests still passed while their recording was lost. Later full runs with a slower version, on a busier machine, took 18.8 and 18.9 min with 5 and 2 failures.

`race-strategy` needs three parts of about 380 s each. Its longest file, `stint-strategy.spec.ts`, takes 354 s and fits in one part, so it does not have to be split. Every `race-strategy` spec file launches its own servers, so files can run on separate runners. Three files, including `stint-strategy.spec.ts`, also share one server within a group of tests; files are never divided, so each group stays together. The longest row drops from about 23 min to about 11.

**Tasks**

1. Record times per spec file instead of per project, and refresh them from a `main` run on a schedule. A new file counts as the median until measured.
2. Split `race-strategy` into parts. This ships alone and brings the largest gain.
3. Reassign the `seeded-imports` specs to their owners.
4. Replace the shard planner in `affected-verification.ts` with one that takes the affected `test:e2e` tasks from Turborepo and only divides them over runners. Turborepo decides what runs; our script decides where. Update the Playwright projects, workflow matrix, completion receipts and selection tests together.
5. Extend `test:shards` to reject a spec with no owner or two owners.
6. Reduce per-job setup: measure checkout, dependency restore and build download, then trim the largest.
7. Update ADR 0016, which currently preserves shard identities.

### Rest of the critical path

- Start seeding as soon as the plan job finishes. `race-strategy` and fresh-install jobs do not wait for it.
- Gate E2E and visual jobs on build, static checks, unit and smoke only. Integration runs alongside them.
- Split integration across three runner legs, two processes each. Keep whole-recording replays in their own leg.
- Record integration file times the same way as E2E and use them to balance legs.
- Cache base screenshots by base commit and renderer inputs. Each render job spends about 124 s recapturing them.
- Move the unit run from pre-commit to pre-push, affected files only. Keep lint, typecheck and shard checks on commit.

## W2: remove duplicate work

|Test|Proposal|Coverage kept by|
|---|---|---|
|`engineer-recording-presets.test.ts`|Compare both routes on one short preset. Move its fuel and pit assertions onto the baseline replay.|`callout-baselines` replays every preset once|
|`callout-baselines.test.ts`|Replay AC Evo once and share the snapshot between its two tests.|Same assertions|
|`multi-game-callouts-replay.test.ts`|Trim each recording to the window its assertion needs.|Same assertions|
|`ac-evo-free-roam-visit`, `f1-rewind-live`, `ac-evo-time-attack` (220 s)|Find the shortest prefix that still reproduces the event.|Same assertions|
|`race-strategy` `baseline.spec.ts`, `generation-evidence.spec.ts`|Move to Bun integration tests; neither uses a page.|Same assertions|

Everything else goes through the audit in W4.

## W3: smoke, integration and unit tiers

Today's suites mix purpose with cost. `tooling` is a subject area, not a tier, and 97 `.test` files sit outside every manifest.

### Tier criteria

The tier table, the three integration lanes and one good and one bad example per tier are in [Choosing a test tier](../contributing/testing.md).

### Smoke set

Pick from existing specs rather than writing new ones:

1. A fresh install starts and shows the Setup Wizard.
2. An existing database upgrades and opens.
3. UDP packets from one game appear on the live dashboard.
4. A completed lap is saved and listed.
5. A saved lap opens in Analyse.
6. Two laps open in Compare.
7. A session exports and imports again.
8. Settings persist after a restart.
9. Each registered game's home route loads.

### First-pass audit

All 927 test files were scanned for database, process, server, recording and file access, and matched with CI timings. The scan is pattern-based, so it yields candidates, not verdicts.

|Current home|Files|Candidates to move|
|---|---|---|
|Unit|433|40 touch a database, server, process or recording: likely integration. Another check: 71 import `packages/db/index` directly or indirectly.|
|Integration|229|22 show no I/O and run under 1 s: likely unit|
|Tooling|45|17 start processes: likely integration. The other 28 need review; many write temporary files.|
|No manifest: client|57|Unit or integration, by criteria|
|No manifest: other `.test` files|40|Mostly recording and backend E2E: likely integration|
|Playwright specs|123|Browser lane, except about 9 journeys chosen for smoke|

Clear misfits:

- **Unit to integration:** `runtime/database-write-coordination`, `runtime/worker-sql`, `runtime/http-access-compiled`, `db/migrations/runner-idempotence`, `lap-replay` `evo-scene-selection` and `f1-scene-routes`, `telemetry-processor` `batch`, and `capture-splitting` `cancellation`.
- **Integration to unit:** 13 `live-engineer-core/test/race-events` files, `runtime/update-check`, `runtime/release-feature-flags`, `tracks/model/track-turn-counts`, and `game-ac-evo` `ac-evo-carsetup-knobs`.
- **Needs a look:** five `game-acc` broadcast files. They show no I/O patterns but cover a socket client.
- **Too slow for unit:** `tracks/ac-evo-corridor-orientation` (14.7 s), `racing-line-confidence` (7.4 s) and `racing-line-solve` (5.0 s). Shrink the input or move them.

### Tasks

1. Write the criteria into `docs/contributing/testing.md` and link it from `AGENTS.md`.
2. Produce a ledger with one row per file: current suite, target tier and lane, reason, median time, and the W4 verdict.
3. Make the folder decide the tier: `test/unit`, `test/integration`, `test/recording` and `test/e2e` in each workspace, and `tests/smoke` in `apps/e2e`. Each folder has one script with a plain file pattern as its Turborepo input. Then delete the 70 suite manifests and the generated inputs in `turbo-inputs.ts`. Remove the `tooling` suite; its files become unit or integration tests owned by tooling packages.
4. Enforce unit rules. Extend the existing `RACEIQ_UNIT_TESTS` guard to reject database, process and server use, and report files over budget.
5. Move files one owner at a time, comparing test counts before and after each move.

### What runs where

|Stage|Unit|Integration core|Integration recording|Integration browser|Smoke|
|---|---|---|---|---|---|
|Commit|No|No|No|No|No|
|Push|Affected|No|No|No|No|
|Local, on demand|`bun run test:unit`|`bun run test:integration`|Opt-in|`bun run test:e2e --affected`|`bun run test:smoke`|
|Pull request|Affected|Affected|Affected|Affected features|**All**|
|`main`|All|All|All|All|All|

Lint and typecheck run at commit, on pull requests and on `main`. Visual comparison runs only on pull requests that affect UI.

Browser tests do not run on `main` today. Adding them catches interactions between separately merged pull requests, and any feature that affected selection wrongly skipped. The cost is all nine feature runners after each merge.

## W4: audit whether each test is needed

Each ledger row gets one verdict:

|Verdict|When|
|---|---|
|Keep|Catches a plausible user-visible fault that nothing cheaper catches|
|Shrink|Valuable, but its input is larger than the assertion needs|
|Demote|The same fault can be caught in a cheaper tier|
|Merge|Another test covers the same behavior with the same setup|
|Delete|Checks source text, wiring, defaults or removed behavior, or is fully covered elsewhere|

Order of work: files over 10 s first (19 integration files, 1,039 of 1,201 s), then E2E specs, then the rest. Start E2E with `race-strategy` and `lap-replay`, which hold half of all E2E test time. A spec that checks calculated values rather than browser behavior is a candidate for a Bun integration test. Cheap unit files get a light review, because deleting them saves almost nothing.

**Proof for merge and delete:** break the behavior the test protects and show that a remaining test fails. Record the fault and the catching test in the ledger. If nothing catches it, keep the test. `fallow mutation --plan` can suggest faults; running mutants needs separate approval.

## W5: let Turborepo choose the tests

**Rule: if a package needs something, it imports it and declares it in `package.json`.** Turborepo then selects tests from the package graph. We stop maintaining file lists, impact tasks and our own import graph.

### Why the current setup needs hand-written lists

- Features get app code by injection, so the graph has no edge from `settings` to the button it renders. The lists put those edges back by hand.
- `test:e2e` depends on the full app build. Turborepo follows that link, so every feature would always be affected. The separate `e2e:impact` tasks exist to avoid this.
- `apps/backend` owns 1,038 of 1,201 s of integration tests. It is one package, so one changed dependency reruns them all.

### Target structure

|Layer|Holds|Depends on|
|---|---|---|
|Foundation packages|Contracts, telemetry, database, game metadata|Other foundation packages|
|`client-ui` (new)|Buttons, dialogs, tabs and other shared controls|Nothing from features or apps|
|`client-platform` (new)|Request transport, sign-in, settings and game stores, units, translations|Foundation|
|Feature packages|UI, server routes, contracts and all their tests|Foundation, `client-ui`, `client-platform`|
|`apps/client`, `apps/backend`|Routing, startup and wiring only|Everything|
|`apps/e2e`|Smoke and journeys that cross features|Both apps|

Feature E2E still runs against the complete compiled app. The build becomes a CI prerequisite that provides an artifact, not a Turborepo dependency of the test. Local `test:e2e` scripts build first.

This leaves one known gap: a change only to app wiring does not select feature E2E. Smoke and the `apps/e2e` journeys cover it on the pull request, and `main` runs everything.

### What the simulation shows

The declared package graph was simulated on the same runs with the 16-runner layout, treating the lockfile, root config and shared E2E setup as "select everything". The nine-runner layout lowers all three costs; the package graph then averages 76 min.

|Selection|Failed feature runs it would have caught|Modeled E2E runner minutes, mean|
|---|---|---|
|Everything|18 of 18|98|
|File imports|14 of 18|73|
|**Package graph**|**18 of 18**|**90**|

On the last 40 `main` commits, the package graph would average 74 min.

**This is weak evidence of safety.** For 15 of the 18 failures, the package graph selected every feature, so nothing could be missed. Only three failures tested whether it skips the right things. The 18 cover 12 feature and branch pairs on seven branches, and some may be flaky. The simulation also ignored injected app code, which the graph cannot see until W5 is done. It justifies the pilot, not a switch. S18 and S22 must provide the real proof.

The saving on pull requests is small at first, because most of them touch packages that every feature uses. The structure pays off in three steps:

1. **Reuse unit and integration results between pushes.** A push then reruns only packages affected since their last passing result. The saving is not modeled yet; S19 measures it. E2E results stay uncached, so this does not shorten E2E.
2. **Remove unneeded edges.** Average selected feature E2E time is 1,395 s. It would fall to 1,108 s if features no longer reached `backend-core`, and to 747 s without `shared` and `telemetry-core` as well. These are upper bounds.
3. **Move backend code out with its tests**, so a change reruns one package instead of all of `apps/backend`.

Splitting `shared` and `backend-core` by folder was also simulated and gave no gain. Features must depend on narrow contracts instead of whole implementations.

### Tasks

1. **Cache:** save unit and integration results per suite for each pull request, and run whole packages in CI instead of selected files. Both must change together: if a pass covered only some files, reusing it as a pass for the whole package would be wrong. Sampled backend jobs already ran almost every file, so this costs little.
2. **Client packages:** extract `client-ui` from `components/ui`, then `client-platform`. Features import both directly.
3. **Pilot:** convert `session-analyse`, which has one spec file and 22 injected modules. Remove its host adapter and its hand-written inputs, then run S18 to S20 before converting another feature.
4. **Remaining features:** convert one per pull request. Components only one feature uses, such as `ReleaseNotes` or `SessionCleanupDialog`, move into that feature.
5. **Backend:** move the 172 package-only tests to their packages; this replaces phase A2. Then move code and tests together, starting with live engineer (315 s) and session capture (181 s).
6. **Narrow contracts:** replace feature dependencies on `backend-core` where only types or a small service are needed. Measure after each change.
7. **Delete the old machinery** once every feature is converted: `e2e:impact` and `browser:*:impact` tasks, `import-graph.ts`, the selection digest, and the project inventory. Keep a small script that turns `turbo query affected` output into a runner matrix.
8. Add a `turbo boundaries` rule that features never import from apps, and update `docs/architecture/feature-packages.md`, ADR 0015 and ADR 0016.

Until a feature is converted, it keeps its hand-written inputs. Switching earlier would skip tests for changes to injected app code.

## Order

|Order|Steps|Covers|
|---|---|---|
|1|[Make CI trustworthy](test-iteration-speed-steps.md#step-1-make-ci-trustworthy)|W0|
|2|[Quick speed wins](test-iteration-speed-steps.md#step-2-quick-speed-wins)|W1, W2, result caching from W5|
|3|[Test tiers](test-iteration-speed-steps.md#step-3-test-tiers)|W3|
|4|[Shared client packages](test-iteration-speed-steps.md#step-4-shared-client-packages)|W5|
|5|[Let Turborepo select features](test-iteration-speed-steps.md#step-5-let-turborepo-select-features)|W5|
|6|[Backend pieces](test-iteration-speed-steps.md#step-6-backend-pieces)|W5|
|7|[Audit whether each test is needed](test-iteration-speed-steps.md#step-7-audit-whether-each-test-is-needed)|W4|

Steps 1 and 2 bring most of the speed and move no product code. Step 6 can run alongside steps 4 and 5. The audit of `race-strategy` and `lap-replay` can start once step 2.5 is done.

## Acceptance criteria

|ID|Criterion|
|---|---|
|AC1|Five consecutive `main` runs pass without reruns.|
|AC2|A pull request with a deliberately failing test cannot be merged.|
|AC3|All 57 client files run in CI and pass.|
|AC4|Every test file has exactly one tier; an unassigned file fails `test:shards`.|
|AC5|Median PR run is 25 min or less over 20 finished runs that include E2E.|
|AC6|Unit, static and smoke results arrive within 8 min, median, over the same runs.|
|AC7|No E2E runner has a median above 12 min, and no integration leg above 7 min.|
|AC8|Unit files that open a database, server or process fail with a message naming the right tier.|
|AC9|Smoke has at most 12 scenarios, finishes in 4 min and runs on every non-draft pull request that changes code.|
|AC10|Every merged or deleted test has a recorded fault and the test that caught it.|
|AC11|Test counts match before and after every move, apart from ledger-approved removals.|
|AC12|For 20 replayed commits, narrower selection skips no test or feature job that fails under full selection.|
|AC13|Every E2E spec has exactly one owner. Every feature runs in its own process with its own server and database, and `CI result` reports it by name. No `seeded-shard-N` or `seeded-imports` row remains.|
|AC14|A change to one feature's own UI code or specs selects only that feature's E2E, features that really depend on it, and smoke.|
|AC15|Over 20 finished runs with every feature selected, median E2E runner time is at most 100 min and p90 queue time at most 8.9 min. Today's values are 93 and 8.9.|
|AC16|All parts of a split feature together run each of its tests exactly once.|
|AC17|No workspace `turbo.json` lists another workspace's files or tasks to steer test selection. Only repository-wide files, such as the lockfile and base TypeScript config, are listed, once, in the root config.|
|AC18|A new feature workspace with tests in the standard folders is selected and run by CI without editing Turborepo config, an inventory or a workflow.|
|AC19|A second push reuses cached unit and integration results for every package whose inputs did not change.|
|AC20|Features import nothing from `apps/*`, and no feature receives shared controls, stores or transport by injection. Passing one whole page into another is allowed where it is documented.|
|AC21|Every recording test file runs on `main`, or is listed with the reason why it cannot.|

### State on 2026-12-26

The newest `main` run, [51909843985](https://github.com/SpeedHQ/RaceIQ/actions/runs/51909843985), passed every selected job at the first attempt in 17.5 minutes. `main` is not stable yet: the run before it failed.

|Measure|[51904212829](https://github.com/SpeedHQ/RaceIQ/actions/runs/51904212829)|[51909843985](https://github.com/SpeedHQ/RaceIQ/actions/runs/51909843985)|Target|
|---|---:|---:|---:|
|Run start to end (min)|27.7|17.5|25 (AC5, pull requests)|
|Slowest integration job (min)|5.9|5.4|7 (AC7)|
|Median browser runner (min)|11.5|9.4|12 (AC7)|
|All browser runners (min)|51|43|100 (AC15)|

Two browser features now share one runner, so a full run starts five browser jobs instead of ten. The two small result jobs that only repeated `CI result` are gone.

Runs that failed on this day:

|Run|Cause|Handling|
|---|---|---|
|[51891238752](https://github.com/SpeedHQ/RaceIQ/actions/runs/51891238752)|Two unrelated tests cut off at the same moment on Megavault|Runner freeze, open|
|[51895087094](https://github.com/SpeedHQ/RaceIQ/actions/runs/51895087094)|A gap of 126 ms between live frames; a Race Engineer question was erased while the previous one was being sent|Gap: cause unknown, the test now prints frame times (#744). Question: product bug, fixed (#745)|
|[51899199307](https://github.com/SpeedHQ/RaceIQ/actions/runs/51899199307)|LMU index and clean seed tests over their time limits on a slow Megavault|Shorter recordings (#746)|
|[51899297352](https://github.com/SpeedHQ/RaceIQ/actions/runs/51899297352)|Three unrelated tests cut off while the whole machine froze for 20 s|Runner freeze, open|
|[51905507098](https://github.com/SpeedHQ/RaceIQ/actions/runs/51905507098)|A database upgrade test ended early; its cleanup hid the reason|Cause unknown, the test now reports the original error (#747)|

Megavault freezes as a whole for up to 40 seconds. The runner maintainers measured this on the host. The cause is not proven: a cache feature enabled there at 01:20 UTC and the disk pool that holds Docker's storage are the two suspects. Jobs of a few seconds also take about 93 seconds on Mars runners; that cause is not known either.

Still open: AC1 has one green run in a row. The other criteria wait for the same things as in the list below.

### State on 2026-12-25

`main` is green. Run [51848717474](https://github.com/SpeedHQ/RaceIQ/actions/runs/51848717474) passed every job at the first attempt.

|Measure|[51818353368](https://github.com/SpeedHQ/RaceIQ/actions/runs/51818353368)|[51826709824](https://github.com/SpeedHQ/RaceIQ/actions/runs/51826709824)|[51848717474](https://github.com/SpeedHQ/RaceIQ/actions/runs/51848717474)|Target|
|---|---:|---:|---:|---:|
|Run start to `CI result` (min)|66.4|59.5|35.8|25 (AC5, pull requests)|
|Unit result (min)|8.8|5.3|4.8|8 (AC6)|
|Static result (min)|21.3|18.1|6.6|8 (AC6)|
|Smoke result (min)|8.6|18.8|35.5|8 (AC6)|
|Slowest integration job (min)|13.5|12.1|5.2|7 (AC7)|
|Median browser runner (min)|8.3|9.0|9.1|12 (AC7)|
|All browser runners (min)|79|81|81|100 (AC15)|

The third run is the first one in which each integration job runs only its own part. The first run needed a second attempt for the macOS job, because GitHub had no machine for it. Smoke needs 2 to 4 minutes itself; in the third run it waited 26 minutes for a free runner.

Still open:

|Criterion|Waits for|
|---|---|
|AC1|Five `main` runs in a row; one so far|
|AC2|An admin who makes `CI result` a required check|
|AC5, AC6, AC15|20 finished pull request runs. Free runners decide the smoke time, so AC6 is at risk|
|AC7|Ten runs with real integration parts; one so far|
|AC12, AC17|Input lists of specs that still live in `apps/e2e` and of `game-lmu`. File selection is deleted; [ADR 0030](../adr/0030-test-tiers-and-ci-layout.md) lets the lists only get shorter|

AC5 to AC7 are targets estimated from measured job times, not promises. For AC5 the estimate is about 23 min: 8 min for the fast checks, 3.5 min in the queue, 11 min for the slowest runner and the result job. Queue time is the largest risk.

## Edge cases

|ID|Case|Handling|Criteria|
|---|---|---|---|
|E1|A selected job is skipped because its dependency failed|`CI result` compares outcomes with the plan and fails|AC2|
|E2|Documentation-only change|The plan selects nothing; `CI result` passes explicitly|AC2, AC9|
|E3|E2E runs while integration fails|Accept the extra runner time; the run still ends red|AC2, AC5|
|E4|Integration leg runs out of memory|Two processes per leg; recordings isolated; a killed process fails the leg|AC1, AC7|
|E5|A new or slow file unbalances a leg or a feature's parts|Unknown files get the median time; the budget report names them|AC7|
|E6|One file mixes tiers|Split it; never list it twice|AC4, AC11|
|E7|Tests share order or global state and fail after a move|Run the moved file alone and with its new suite before merging|AC1, AC11|
|E8|Shared or global input changes, or the diff base is missing|Run the whole owner, as today|AC12|
|E9|Trimming a recording hides warm-up behavior|Compare events in the retained window with the full replay|AC10|
|E10|Test passes on Linux but fails on Windows|Unit tier stays runnable on both; platform-only tests state why|AC1, AC8|
|E11|Shared code changes and every feature is selected|This is the normal case; about five runners start and AC15 tracks the cost. If the queue grows, raise the 450 s target so fewer runners are needed|AC5, AC15|
|E12|One spec file is longer than the 450 s target|Planner gives it its own part and reports it; split the file by scenario|AC7, AC16|
|E13|A spec changes shared seeded data|It runs last and alone within its feature; no other feature uses that database copy|AC1, AC13|
|E14|A spec covers two features|The owner is the feature whose behavior it asserts; split it if it asserts both|AC4, AC13|
|E15|A new feature workspace has specs but no `test:e2e` script, or has no timing|The tier check fails and names the workspace; missing timings use the median|AC13, AC18|
|E16|The number of parts changes between runs|Only `CI result` is a required check, so part names may change|AC2, AC16|
|E17|A spec only passed because another feature's spec ran before it|Run each feature alone before removing the mixed rows; fix the hidden setup|AC1, AC13|
|E18|One part fails or never starts|Each part leaves its own receipt; a missing receipt fails `CI result` and names the feature|AC2, AC16|
|E19|A packed feature fails, hangs or leaves its server running|Each has its own time limit and cleanup; the rest of the pack still runs and reports|AC13|
|E20|Only app wiring changes|Smoke and `apps/e2e` journeys run on the pull request; `main` runs every feature|AC12, AC14|
|E21|Request types come from the whole backend, which would make features depend on the app|`client-platform` provides an untyped transport; each feature types it with its own routes. Prove this in the pilot before other features move|AC20|
|E22|A translation changes, and every feature depends on `client-platform`|Every feature is selected at first. If translations often cause this, move each feature's messages into its package|AC14, AC15|
|E23|A test reads a file its package does not declare|Turborepo would reuse a stale pass. Move the file into the package or a declared fixtures package; `main` runs without the test cache|AC12, AC19|
|E24|A flaky pass is cached|Only the same inputs reuse it; the uncached `main` run exposes it|AC1, AC19|
|E25|Extraction creates a dependency cycle|The boundary check fails; move the shared contract to a foundation package|AC20|
|E26|A feature is half converted|Its hand-written inputs stay until its own pull request removes the host adapter|AC12, AC17|

## Validation

The entry point here is the CI pipeline, so scenarios run through real pull requests and extend the existing selection and shard tests.

|Scenario|Setup and action|Expected result|Covers|
|---|---|---|---|
|S1|Draft-free PR with one broken unit test|Unit job and `CI result` fail; merge blocked|AC2, AC6, E1|
|S2|Documentation-only PR|No test jobs; `CI result` passes|E2|
|S3|PR changing one `race-strategy` UI file|Only `race-strategy` parts, real dependents and smoke run; the parts together report every test once|AC7, AC11, AC14, AC16, E12|
|S4|PR with a broken integration test only|E2E starts without waiting; run ends red|AC2, E3|
|S5|Add an unassigned test file, then a unit file that opens SQLite|`test:shards` fails; then the unit guard fails|AC4, AC8, E6|
|S6|Compiled build runs the smoke suite, then once more with the server prevented from starting|Passes within budget, then fails|AC9|
|S7|Apply each fault recorded in the ledger|The named remaining test fails|AC10, E9|
|S8|`test:affected-replay` and paired runs over 20 commits, including a global-input change|No failing test is skipped|AC12, E8|
|S9|Run every integration leg five times, with one added file that has no recorded time|No kills; legs stay within target|AC1, AC7, E4, E5|
|S10|Run moved files alone and in their suite, on Linux and Windows|Same results and counts|AC3, AC11, E7, E10|
|S11|Collect timings after each workstream merges|Medians meet targets|AC1, AC5, AC6, AC7, AC15|
|S12|PR changing one `setups` UI file|`setups` runs alone on one runner, with real dependents and smoke; no other feature starts|AC13, AC14|
|S13|PR changing the database schema|Every feature runs on about nine runners; queue and runner time are recorded|AC12, AC15, E11|
|S14|Run each feature alone on a fresh seeded database, then compare its tests with the old rows|All pass, and the combined test list is identical|AC11, AC13, E13, E17|
|S15|Add a spec outside a tier folder, a spec matched by two workspaces, then a workspace with specs but no `test:e2e` script|The tier check fails each time and names the file or workspace|AC4, AC13, E14, E15|
|S16|Break one test in one `lap-replay` part, then cancel a part|`CI result` fails both times and names `lap-replay`|AC2, E16, E18|
|S17|In one pack, make the first feature fail and the second hang|Both are reported by name; the remaining features still run and pass|AC13, E19|
|S18|After converting a feature, change a shared control it renders, one it does not depend on, and a backend module behind one of its routes|Selected, not selected, selected, with no selection list edited|AC14, AC17, AC20, E21|
|S19|Push a pull request twice, changing one package the second time|Other packages report cached results; the changed package and its dependents rerun|AC19, E24|
|S20|Change only app wiring; change one translation; make a feature import from `apps/client`; add a dependency cycle|Smoke and journeys run; all features run; the boundary check fails for the last two|AC12, AC20, E20, E22, E25|
|S21|Add a throwaway feature workspace with one unit test and one spec|CI selects and runs both without any config change|AC18, E15|
|S22|Compare old and new selection over 40 `main` commits before deleting the old machinery, including an undeclared file read|No failing test is skipped; the undeclared read is reported|AC12, AC17, E23, E26|
|S23|Break one recording test on a branch, then run the recording leg on `main` with the fault removed|Red, then green; every listed file appears in the report|AC21, E4|
|S24|Run each of the five suspect specs 20 times alone and 20 times with its feature|All pass, or a cause is recorded|AC1, E17|
|S25|Compare the same revision with and without cached base screenshots, then change a font or renderer version|Same result; the change causes a new capture|AC5|
|S26|Commit, then push, with one broken unit test|The commit succeeds; the push is stopped|AC6|
|S27|With the compiled build, record live packets, force-stop the app, restart, let the recording split, and replay it; also open a recording made before the change|All data is recovered and replayed|AC11|

Results are recorded here. A workstream is complete only when its scenarios have run and passed.

### Pilot report for step 5.2

`session-analyse` was selected with the old list and with the package graph, on the same code. Changed files of the last 40 `main` commits were mapped to their current paths; 169 of 2,263 files no longer exist and were left out. The replay checks selection only. It ran no tests, so it contains no known failing test and only the deliberate faults count as evidence of safety.

|Question|Result|
|---|---|
|Is it safe?|All seven faults in the feature or its dependencies select it. The old list missed one of them: `SectorMap`, which the feature renders but `setups` owned|
|Is it more accurate?|No. Both select it for 38 of 40 commits|
|Is it simpler?|The host, its files and the `e2e:impact` task are gone. `LapAnalyse` is still injected, and `browser:seed:impact` still lists harness, seed and backend inputs|
|What does it cost?|120 files, 456 lines added and 695 removed|
|Did it break anything?|Not known yet. The week after merging has not started|

Of the three faults chosen as unrelated, `setups` and `tracks-catalogue` pages do not select it. A `race-strategy` page does, correctly: the session debrief renders race strategy stints.

Sixteen of the 40 commits ran every suite, 11 of them only because a document or tool config such as `README.md` or `.fallowrc.json` had no owner. With those files ignored, full runs drop to 8 and both versions select the feature for 33 of 40 commits.

**Recommended outcome:** safe but not more accurate, so stop converting. Most commits touch `shared`, `backend-core` or the backend, which every feature depends on. Step 6.4 would have to reduce that before more conversions pay off. The user decides.

## Decisions made

Approving the plan approves these. W5 moves product code, so each feature conversion is its own pull request, and the pilot's results decide whether the rest go ahead.

|Decision|Reason|Cost accepted|
|---|---|---|
|Features share runners of up to 450 s of work; long ones are split|Costs about the same as today, and the slowest row drops from 23 to about 11 min|About 3 min slower than using 16 runners; a job name lists several features|
|E2E starts without waiting for integration|Integration is on the critical path for 12 min|Wasted E2E time when integration fails|
|Unit tests move from pre-commit to pre-push|Commits get faster; pull requests still run them|A broken unit test can be committed locally|
|Browser tests run on `main`|Catches what affected selection skips|About nine runners after each merge|
|Turborepo's package graph selects tests; hand-written lists are removed|New packages need no extra config; no sampled failure was missed, though the sample is weak|Product code must move out of the apps first, one feature at a time|
|Selection by file imports is not used|It cannot see HTTP calls, and would have skipped 4 of 18 sampled failures|About 17 more modeled E2E runner minutes per run, with the 16-runner layout|

One step needs a repository admin: add `CI result` as a required check once `main` is green.

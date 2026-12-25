# Faster iteration: implementation steps

Status: approved, in progress. Steps 1.1 to 1.6 are implemented. The first `main` run after the merge ([51570689326](https://github.com/SpeedHQ/RaceIQ/actions/runs/51570689326)) meets `1.1-c` (tooling suites pass), `1.2-a` (57 client files, 342 tests, no failure) and `1.3-a` (all 40 recording files ran; one test failed, see step 1.6). Conditions `1.2-c` and `1.6-a` need a pull request with a deliberate failure, `1.6-b` a documentation-only pull request, and `1.6-c` five passing `main` runs. An admin must still require `CI result`.

This document says how to carry out the [test iteration speed plan](test-iteration-speed-plan.md). The plan holds the evidence, the acceptance criteria (AC), the edge cases (E) and the validation scenarios (S). This document refers to them by ID and adds step-level criteria such as `1.1-a`.

A file, symbol, job or script marked **(new)** does not exist yet. Everything else was checked against commit `1c35d720b`.

## Contents

|Step|Delivers|Depends on|
|---|---|---|
|[1.1](#11-fix-the-three-tests-that-fail-only-on-main)|`main` tooling suite passes|Nothing|
|[1.2](#12-run-the-client-tests-in-ci)|57 client test files run in CI|Nothing|
|[1.3](#13-run-the-recording-tests-in-ci)|40 recording test files run in CI|Nothing|
|[1.4](#14-find-and-fix-flaky-e2e-specs)|E2E failures can be trusted|Nothing|
|[1.5](#15-reject-tests-that-belong-to-no-suite)|No test can be silently skipped|1.2|
|[1.6](#16-add-one-required-ci-result)|Red checks block merging|1.1 to 1.5|
|[2.1](#21-reuse-unit-and-integration-results)|Repeat pushes rerun less|1.6|
|[2.2](#22-start-e2e-and-seeding-earlier)|E2E stops waiting for integration|1.6|
|[2.3](#23-record-e2e-time-per-spec-file)|Per-file E2E timings|1.4|
|[2.4](#24-split-race-strategy-into-three-parts)|Longest E2E row drops to about 11 min|2.3|
|[2.5](#25-run-every-feature-separately-on-nine-runners)|Each feature runs and reports alone|2.3, 2.4|
|[2.6](#26-remove-duplicate-recording-replays)|Less replay work|1.6|
|[2.7](#27-split-integration-over-three-runners)|Shorter integration|2.1, 2.6|
|[2.8](#28-cut-fixed-setup-time)|Less waiting per job|2.5|
|[2.9](#29-move-unit-tests-from-commit-to-push)|Faster commits|1.6|
|[2.10](#210-run-e2e-on-main)|`main` catches what pull requests skip|2.5|
|[3.1](#31-write-the-tier-rules-and-the-ledger)|One agreed tier per file|1.5|
|[3.2](#32-let-the-folder-decide-the-tier)|No suite manifests|3.1, 2.7|
|[3.3](#33-move-misfiled-tests)|Tests sit in the right tier|3.2|
|[3.4](#34-enforce-the-unit-rules)|Unit tests stay fast|3.3|
|[3.5](#35-add-the-smoke-suite)|Fast proof that the app works|3.2, 2.2|
|[4.1](#41-extract-client-ui)|Shared controls package|3.2|
|[4.2](#42-break-the-contract-cycles)|Shared contracts in foundation packages|3.2|
|[4.3](#43-extract-client-platform)|Shared stores, hooks and transport package|4.1, 4.2|
|[5.1](#51-convert-session-analyse-the-pilot)|First feature selected by Turborepo|4.3, 2.5|
|[5.2](#52-decide-whether-to-continue)|Go or stop|5.1|
|[5.3](#53-convert-the-other-features)|All features selected by Turborepo|5.2|
|[5.4](#54-delete-the-old-selection-code)|No hand-written selection|5.3, 6.1|
|[6.1](#61-move-tests-that-do-not-need-the-backend-app)|Backend tests rerun less often|3.2|
|[6.2](#62-move-live-engineer-tests)|Live engineer owns its tests|6.1|
|[6.3](#63-move-session-capture-code-and-tests)|Session capture has one owner|6.1|
|[6.4](#64-narrow-what-features-depend-on)|Fewer features selected per change|5.3|
|[7.1](#71-audit-race-strategy-and-lap-replay-e2e)|Less E2E work|2.5|
|[7.2](#72-audit-everything-else)|Every test has a reason to exist|3.3|

```mermaid
flowchart LR
  S1[1 Trustworthy CI] --> S2[2 Quick wins]
  S1 --> S3[3 Test tiers]
  S2 --> S5[5 Features]
  S3 --> S4[4 Shared client packages]
  S4 --> S5
  S3 --> S6[6 Backend pieces]
  S2 --> S7[7 Audit]
  S3 --> S7
```

Steps 6.1 and 6.3 can run alongside steps 4 and 5. Step 7.1 can start as soon as 2.5 is done.

## Rules for every step

1. **One pull request per step**, unless the step says otherwise. Do not start a dependent step until its prerequisites are merged and their exit conditions hold.
2. **Never move product code and change what its tests check in the same pull request.** Test files may change location and import paths only.
3. **Keep test counts.** Record the number of tests before and after. A difference needs a ledger entry (step 3.1) with proof.
4. **Do not skip, loosen or retry a test to make a step pass.** Do not raise a timeout without a measured reason in the pull request.
5. **No dynamic imports**, no forwarding files left at the old location, and no `apps/*` import from a package.
6. **Checks before handoff:** `bun run typecheck`, `bun run lint`, `bun run test:shards`, the tests named in the step, and `fallow audit --format json --quiet --explain --gate-marker agent`.
7. **Commands must work on Windows and macOS**, because `AGENTS.md` requires it. New CI logic is TypeScript run by Bun, not shell.
8. **Release notes:** add or update one bullet under `### Internal` in `UNRELEASED.md`, following the update-release-notes skill. A product bug fixed on the way gets its own bullet under `### Fixes`.
9. **When a script or command changes**, search package manifests, workflows, `lefthook.yml`, `AGENTS.md`, `README` files and `docs/` for the old name and update every match in the same pull request.
10. **Record results** in the plan's Validation section: scenario, commit, command or run link, and outcome. A planned or skipped scenario is not proof.
11. **Changing `.github/`, `turbo.json`, `bun.lock` or `packages/tooling/ci/affected-verification*` selects everything** on that pull request. This is existing behavior, so expect full runs for most of steps 1 and 2.

---

# Step 1: make CI trustworthy

## 1.1 Fix the three tests that fail only on `main`

**Goal.** The tooling suite passes on push events, so `main` can be green.

**Cause, reproduced locally.** `packages/tooling/test/selection/integration/affected-selection.test.ts` passes 10 of 10 in a clean environment. With simulated push-event variables (`GITHUB_ACTIONS`, `GITHUB_EVENT_NAME=push`, `GITHUB_EVENT_PATH` and others) it fails the same three tests as CI:

- `native defaults select committed leaf tests` (line 148)
- `another suite's owned test and manifest do not select unit` (line 185)
- `test helper changes stay local to their owner` (line 216)

`runNestedTurbo` removes `TURBO_*` variables but passes the `GITHUB_*` ones through. The nested Turborepo then appears to take its comparison commit from the push event, and the fixture repository does not contain that commit. Which single variable triggers it was not isolated.

**Prerequisites.** None.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/test/fixtures/nested-turbo.ts`, `runNestedTurbo`|Also remove `GITHUB_*` variables from the child environment|
|`packages/tooling/test/selection/integration/affected-selection.test.ts`|Add one test that runs selection with push-event variables set|
|`packages/tooling/test/affected-canary.ts`, `packages/tooling/test/affected-replay.ts`|Check whether they start Turborepo in a copied repository with the same variables; fix them the same way if so|

**Tasks**

1. Add the failing case first: write an event file whose `before` commit does not exist, pass it through the environment, and expect the same selection as without it.
2. Confirm that it fails for the reason above.
3. Extend the existing filter `/^(?:__)?TURBO_/i` so it also drops names starting with `GITHUB_`. Keep `overrides` applied last, so a test can still set such a variable on purpose.
4. Check the two replay scripts.
5. Run the file in both environments.

**Requirements**

- Only the nested fixture environment changes. The real `run-turbo.ts` keeps using `TURBO_SCM_BASE` and `TURBO_SCM_HEAD` from the workflow.
- `CI` stays set, because other behavior depends on it.

**Edge cases**

|Case|Handling|
|---|---|
|A test needs a `GITHUB_*` value|It passes the value through `overrides`, which win|
|Windows variable names differ in case|Keep the case-insensitive match|
|The nested process writes to `GITHUB_OUTPUT` or `GITHUB_STEP_SUMMARY`|Removing the variables also stops fixture output leaking into the real job|

**Commands**

```bash
bun test --timeout 120000 ./packages/tooling/test/selection/integration/affected-selection.test.ts
bun run test:tooling
```

**Acceptance criteria**

- `1.1-a`: all tests in the file pass in a clean environment and with push-event variables.
- `1.1-b`: the new test fails when the filter change is removed.
- `1.1-c`: `test (tooling)` passes on the first `main` run after the merge.

**Validation.** S11 for `main` status. Locally, run the file with and without the variables and record both counts.

**Rollback.** Revert the commit. Nothing else depends on it.

**Move on when** `1.1-c` holds on a real `main` run.

## 1.2 Run the client tests in CI

**Goal.** All 57 files in `apps/client/test` run and pass on every relevant pull request.

**Why they do not run today.** `discoverTestOwners` in `packages/tooling/test/owners.ts` skips the package named `client`. The package has a `test` script, but CI only starts `test:unit`, `test:tooling` and `test:integration`.

**Prerequisites.** None.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/test/owners.ts`, `discoverTestOwners`|Remove the `manifest.name === "client"` exception|
|`apps/client/package.json`|Add `test:unit`, and `test:integration` if needed, calling `run-suite.ts`; keep `test` working|
|`apps/client/test/unit-files.txt` **(new)**, `integration-files.txt` **(new, if needed)**|List each file once. Step 3.2 deletes these again|
|`turbo.json` or `apps/client/turbo.json`|`client#test:unit` depends on `i18n:compile`, as `client#typecheck` already does|
|`packages/tooling/test/turbo-inputs.ts`, `generateTurboInputs`|Remove the special handling of `clientRoot` that owners now cover|
|`packages/tooling/test/integration/owner-runner.test.ts`|Update expectations that say the client is not an owner|
|The three failing client test files below|Fix the product or the expectation|

**The nine known failures** (local run on Windows: 333 passed, 9 failed)

|File|Test|Observed|Decide first|
|---|---|---|---|
|`lmu-rpc-identity.test.ts`|`routes direct TrackDetail map and lap requests using the full layout ID`|One extra request: `/api/track-boundaries/spa_2023%2Fspawec`|Is the boundary request intended? If so, add it to the expected list|
|`lmu-rpc-identity.test.ts`|`renders LMU live header names from semantic string IDs instead of sentinel ordinals`|`Race strategy UI requires its application host provider`|Wrap the render in the provider the app uses|
|`replay-scene-placement.test.ts`|`uses fresh geographic samples, compass heading, and measured altitude`|`z` is `-0`, expected `0`|Return `0`, or compare numerically|
|`replay-scene-placement.test.ts`|`keeps measured iRacing positions when compass heading is absent`|`yaw` is π, expected `0`; `z` is `-0`|**Possible product bug.** Find the commit that changed the default heading and whether it was intended|
|`replay-scene-placement.test.ts`|`2D geographic path uses track origin and preserves missing-sample gaps`|`-0`, expected `0`|Same as the first `-0` case|
|`telemetry-capabilities-ui.test.ts`|`formats f1-2025 portable gear 1 as N`, `gear 2 as 1`, `gear 3 as 2`|Expected markup with fixed CSS classes is missing|Check that the gear label is right, then assert the label, not the class list|
|`telemetry-capabilities-ui.test.ts`|`forwards available AMS2 pressures into the live tire grid`|`25.3` is missing from the markup|**Possible product bug.** Check whether AMS2 pressures still reach the live tire grid|

**Tasks**

1. Run the suite on Linux and compare with the Windows result. Add any Linux-only failure to the table.
2. For each failure, find the commit that changed the behavior with `git log -S` or `git bisect`. Decide whether the product or the test is wrong, and write the decision in the pull request.
3. Fix product bugs in their own commits, each with a release note.
4. Sort the 57 files: files that use a database, server or process go to integration, the rest to unit.
5. Make `client` a normal owner and add the scripts, manifests and task dependency.
6. Run the suite through `run-suite.ts`. It starts Bun from the repository root, not from `apps/client`, so check that the `@/` alias and relative file reads still resolve.
7. Check that a change in `apps/client/src` selects `client#test:unit`.

**Requirements**

- No failing test is skipped, deleted or marked as expected to fail.
- Translations are compiled before the tests start, on a clean checkout too.

**Edge cases**

|Case|Handling|
|---|---|
|A test reads a file relative to `apps/client`|Resolve it from `import.meta.dir`|
|Tests share global DOM or store state and fail when run in parallel with other files|Isolate the state in the test; do not force one worker for the whole suite|
|`src/paraglide` is missing on a fresh clone|The task dependency on `i18n:compile` creates it|
|A test passes on Linux and fails on Windows|Fix it; the unit tier must run on both (E10)|
|The yaw or AMS2 case turns out to be a user-visible bug|Fix it in a separate pull request that merges first|

**Decisions on the nine failures.** All nine tests were outdated; no product code changed.

|Tests|Decision|
|---|---|
|Three heading and position tests|#632 deliberately moved every game to one track frame with north at −Z, so a car heading north now has yaw π and a negative `z`|
|Three F1 gear tests|#487 made every parser output one gear numbering (0 is R, 11 is N, forward gears unchanged), and the F1 parser converts to it|
|Track detail requests|The map now draws track edges, so the boundary request is intended|
|LMU header names|The test rendered the dashboard without the race strategy provider that the app root supplies|
|AMS2 pressures|#487 removed the tire sections from the shared live dashboard. The owner confirmed this was intended. The test now checks the combo dash, and `streaming-data.test.ts` already covers the Tires overlay|

All 57 files are unit tests: none uses a database, server or process.

**Commands**

```bash
bun run --cwd apps/client test
bun packages/tooling/test/run-suite.ts unit --package client
bun run test:shards
```

**Acceptance criteria**

- `1.2-a`: AC3. All 57 files run in CI and pass.
- `1.2-b`: the number of tests in CI equals the number in a local `bun run --cwd apps/client test`.
- `1.2-c`: a pull request that breaks one client test ends red.
- `1.2-d`: every one of the nine failures has a recorded decision.

**Validation.** S10 on Linux and Windows; S1 with a client test as the broken test.

**Rollback.** Revert the owner change. Product fixes stay.

**Move on when** `1.2-a` to `1.2-d` hold.

## 1.3 Run the recording tests in CI

**Goal.** The 40 files listed in the nine `e2e-files.txt` manifests run automatically.

**Why.** The only workflow that starts `test:e2e:recordings` is `native-replay.yml`. It runs by hand, for one of five games at a time. Pull requests and `main` never run these files, and neither the backend nor the `frontend-contract-tests` files can be chosen there.

**Prerequisites.** None. Their run time is unknown, so measure it first.

**Files and symbols**

|File|Change|
|---|---|
|`.github/workflows/build-test.yml`, job `test-suites`|Add a `recordings` leg|
|`packages/game-lmu/package.json`, `packages/game-ams2/package.json`|These set `raceiq.testOwner: false`; confirm that their nested test packages still list and run their files|
|`packages/tooling/test/run-turbo.ts`|No change expected: it already limits `test:e2e:recordings` to two owners at a time in CI|

**Tasks**

1. Run all 40 files on a CI-sized Linux runner. Record time, peak memory and failures per file.
2. Fix or explain each failure, as in step 1.2.
3. Add the leg. On pull requests it runs `--affected`; on `main` it runs everything.
4. If the leg takes more than 15 minutes, run it on `main` only until step 2.7 balances it. Write that decision and the measured time in the plan.

**Requirements**

- The leg pulls its fixtures through the existing fixture cache, with its own cache key.
- Its result counts in `CI result` (step 1.6).

**Edge cases**

|Case|Handling|
|---|---|
|Tests need Windows or a running game|Keep them out of the leg, and list them with the reason in `docs/contributing/telemetry-recordings.md`|
|Fixed UDP ports collide|`apps/backend` `udp-recording` uses fixed ports and runs its files one after another; keep it as one owner|
|The leg runs out of memory|Lower `RACEIQ_E2E_RECORDINGS_CONCURRENCY` to 1 before splitting (E4)|
|A fixture is missing|Run the `bun run fixtures:pull` command that the test prints, and add it to `DECLARED` if its name is built at runtime|

**Commands**

```bash
bun packages/tooling/test/run-turbo.ts test:e2e:recordings
bun run test:e2e:recordings
```

**Acceptance criteria**

- `1.3-a`: AC21. Each of the 40 files runs on `main`, or is listed with a reason why it cannot.
- `1.3-b`: a broken recording test makes the run red.

**Result.** Measured in a Linux container with 6 CPUs and 12 GB, two packages at a time: 14.2 minutes for all 40 files, without a memory kill.

|Package|Time|
|---|---:|
|`backend`|13.7 min|
|`game-lmu-tests`|3.1 min|
|`game-f1-2025`|1.2 min|
|The other seven|under 20 s each|

- Installing and downloading fixtures takes the job over 15 minutes, so job `test (recordings)` runs on `main` and on manual runs only, until step 2.7 divides `backend`.
- It is a separate job, not a leg of `test-suites`, because the browser jobs wait for every leg of that matrix.
- Three tests were outdated and are fixed: two MoTeC tests did not register the game adapters, and one iRacing test expected the yaw sign from before #632. No product code changed.
- The upgrade tests need the release tags, which a checkout with `fetch-depth: 0` has. One of them cannot pass as root, because root ignores file permissions.
- One ACC test skips itself because its recording was removed. It is listed in [telemetry recordings](../contributing/telemetry-recordings.md#recording-tests-that-cannot-run).

**Validation.** S23.

**Rollback.** Remove the leg.

**Move on when** two `main` runs in a row pass with the leg enabled.

## 1.4 Find and fix flaky E2E specs

**Goal.** A red E2E run means that the change broke something.

**Specs to check.** These failed on more than one unrelated branch in the 42 sampled runs:

|Spec|Test|Branches|
|---|---|---|
|`packages/race-strategy/test/e2e/stint-strategy.spec.ts`|`E2/E5 persisted per-lap thermal population, percentile overlays, focus and responsive view`|4|
|`packages/race-strategy/test/e2e/baseline.spec.ts`|`active baseline invalidates and restores across source rebuild, correction, and deletion`|2|
|`packages/race-strategy/test/e2e/contract.spec.ts`|`invalid native lap contributes completion and fuel rate but not pace, live and after rebuild`|2|
|`apps/e2e/tests/seeded/compare/channels.spec.ts`|`Spectate keeps time delta visible across categories and channel scrolling`|2|
|`apps/e2e/tests/seeded/dash/radio-playback.spec.ts`|`radio keeps a playing spotter line alive across unrelated toggles`|2|

Failing on several branches does not prove that a spec is flaky. `main` may have been broken at the time.

**Prerequisites.** None.

**Files and symbols.** The five specs above, plus the product code behind any real defect.

**Tasks**

1. Read the failure output of each sampled run. Group failures by error, not by test name.
2. For each spec, check whether the branches shared a base commit that was broken on `main`. If so, it is a real failure, not a flaky one.
3. Run each spec alone, 20 times, on one CI-sized runner, with traces on. Then run it 20 times together with the rest of its feature.
4. Classify it: always passes, fails at random, or fails only after other specs.
5. Fix the cause. Wait for a visible state instead of a fixed time, own the data the test needs, or fix the product race.
6. Run it 20 times again.

**Requirements**

- No Playwright retries are added.
- A product race found this way is a product bug and gets a release note.

**Edge cases**

|Case|Handling|
|---|---|
|It never fails in 40 runs|Record that, keep the spec as it is, and watch it in step 2.5|
|It fails only when run after another spec|Fix the hidden setup now; step 2.5 changes the order (E17)|
|It fails only on slow runners|Measure the slow operation; raise a timeout only with that number written down|

**Commands**

```bash
bun run build:browser
cd apps/e2e
bun ../../packages/tooling/playwright-ci.ts test --project=race-strategy --repeat-each=20 stint-strategy.spec.ts
```

Set `E2E_SERVER_MODE=compiled` and the `PW_SERVER_SET` that `run-browser-verification.ts` uses for the same project.

**Acceptance criteria**

- `1.4-a`: each of the five specs has a written cause.
- `1.4-b`: each spec that was changed passes 20 of 20 alone and 20 of 20 with its feature.

**Result.** The causes come from the logs of 44 CI runs and from repeats in Linux containers with 2 CPUs.

|Test|Cause|Outcome|
|---|---|---|
|`active baseline invalidates and restores…`|Product defect in lap detection, below|Fixed; failed 4 of 40 before, 0 of 40 after|
|`E2/E5 persisted per-lap thermal population…`|Failed at random on the session page that #677 replaced: 13 of 35 CI runs before it, 0 of 8 after it|Passes 21 of 21; unchanged|
|`invalid native lap contributes completion…`|Not flaky: two branches broke it on both attempts and passed after their next push|Passes 21 of 21; unchanged|
|`radio keeps a playing spotter line alive…`|Not flaky in 9 later CI runs|Passes 20 of 20; unchanged|
|`Spectate keeps time delta visible…`|#677 deleted the test|None|

**The product defect.** Lap detection ignores a slow trickle of packets, as games send in menus. It judged the rate from one second of packets by the time the server handled them. A server that stalled for a moment therefore looked like a trickle, and RaceIQ then discarded up to a second of good telemetry, including the packet that closes a lap. The first second after start was always discarded. It now needs two slow seconds in a row, measured by arrival time, and the limit is 10 packets per second instead of 30. `packet-rate-filter.test.ts` covers start, stall, trickle, and that live laps match rebuilt laps.

Three more tests failed in complete runs of the feature and are fixed:

- `G1 Strategies page…` expected 5 counted laps of the 6 it sends, which was the defect above. It also copied the placeholder `Track #5` before the track names loaded.
- `live card renders pushed…` sent its laps before it opened the page, so a slow page load missed them. It failed in the old build as well.
- `reprocess discards abandoned…` wrote to the database without waiting for the server's lock.

Repeated alone, `G1` passes 20 of 20, the live card 20 of 20 and `reprocess` 20 of 20.

The repeats with the feature were 2, not 20: one complete run takes over 30 minutes of machine time. The four remaining tests and the three above passed in both. One other test failed once and passed on retry: `E1/E2/E6/E7/E8/E9 native ingestion…` counted 18 fuel laps live and 19 after a server restart. The same filter caused it: a sender slightly below 30 packets per second, which the starved test machine produces and F1 uses by default, lost telemetry live, while a rebuild after a restart ignores the filter.

**Validation.** S24.

**Rollback.** Revert the individual spec or product fix.

**Move on when** both criteria hold. A spec that cannot be explained blocks step 1.6 only if it failed again in the last ten runs.

## 1.5 Reject tests that belong to no suite

**Goal.** `bun run test:shards` fails when a test file exists that no CI job would run.

**Prerequisites.** 1.2, otherwise the check fails on 57 files.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/test/check-shards.ts`, `checkTestShards`|Compare against every tracked test file, not only those under a known owner's test root|
|`packages/tooling/test/check-shards.ts`, `ordinaryTests`|Also collect `*.spec.ts` for the E2E ownership check|
|`packages/tooling/test/tests/` (existing shard tests)|Add the cases below|

**Tasks**

1. List every tracked `*.test.ts`, `*.test.tsx` and `*.spec.ts` file outside `node_modules`, `fixtures`, `artifacts` and `stories`.
2. Report each `.test` file with no suite.
3. Report each `.spec` file that no project in `createProjects` (`apps/e2e/config/projects.ts`) matches, or that two selectable projects match.
4. Allow the known deliberate exceptions through one named list with a reason each: the `*.ai-eval.ts` files, `record-demo`, `tests/upgrade`, `ui-screenshots`, and disabled owners whose nested package owns the files.
5. Fail if an exception no longer matches any file, so the list can only shrink.

**Requirements**

- The check takes less than 5 seconds, because it runs before every commit.
- Messages name the file and say how to fix the problem.

**Edge cases**

|Case|Handling|
|---|---|
|One spec is matched by `tunes` and `tunes-unseeded`|Both select different tests by title. Compare titles, not only paths|
|`lap-replay` ignores `nativeGpuSpecs`, which `lap-replay-webgpu` runs|Counts as one owner|
|Untracked new test file|Include untracked files that are not ignored, so the check helps before the first commit|

**Commands**

```bash
bun run test:shards
bun run test:tooling
```

**Acceptance criteria**

- `1.5-a`: AC4 for the current suites.
- `1.5-b`: adding an unassigned `.test.ts` file and an unmatched `.spec.ts` file each make the check fail with the file name.

**Result.** `test:shards` takes 0.6 s and covers 805 test files and 123 specs.

- The spec half is `apps/e2e/check-spec-owners.ts`, because the project list lives in `apps/e2e` and a package may not import from an app.
- Two exceptions are needed: `tests/upgrade` and `ui-screenshots`, which have their own Playwright configs. `*.ai-eval.ts` files do not match the test patterns, `record-demo` is a project, and the disabled owners' files belong to their nested packages.

**Validation.** S5, first half; S15, first two cases.

**Rollback.** Revert the commit.

**Move on when** the check passes on `main` with no unexplained exception.

## 1.6 Add one required `CI result`

**Goal.** One check tells whether a pull request may merge, and GitHub enforces it.

**Why.** Ruleset `14701737` has an empty `required_status_checks` list, so red pull requests can merge. Job names depend on the matrix, so requiring each job would break when the matrix changes.

**Prerequisites.** 1.1 to 1.5, and `main` green.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/ci/ci-result.ts` **(new)**, `evaluateRun` **(new)**|Pure function: takes the plan and job results, returns a list of problems and a summary|
|`packages/tooling/test/selection/unit/ci-result.test.ts` **(new)**|Tests for `evaluateRun`|
|`.github/workflows/build-test.yml`|Job `ci-result` **(new)** named `CI result`, with `if: ${{ always() }}`|
|`packages/tooling/ci/affected-verification.ts`, `plan`|Add `windows-desktop`, `test-suites` and `fallow` to `expected`; today they are missing|
|`packages/tooling/test/selection/integration/affected-verification.test.ts`|Update expectations for the new entries|
|GitHub ruleset|An admin adds `CI result` as a required check|

**Rules for `evaluateRun`**

|Plan says|Job result|Outcome|
|---|---|---|
|Expected|`success`|Pass|
|Expected|`failure` or `cancelled`|Fail, name the job|
|Expected|`skipped`|Fail, name the job and its failed prerequisite|
|Not expected|`skipped`|Pass|
|Not expected|`success`|Pass, mention it in the summary|
|Not expected|`failure`|Fail|

**Tasks**

1. Write the tests for the table above, then the function.
2. Add the missing `expected` entries.
3. Add the job with `needs` on `plan`, `build`, `macos-desktop`, `windows-desktop`, `test`, `test-suites`, `changelog`, `fallow`, `playwright-e2e` and `visual-regression`. Pass `toJSON(needs)` through an environment variable, not inside the script text.
4. Write the per-job summary to `GITHUB_STEP_SUMMARY`.
5. Merge, and watch it on at least ten pull requests without requiring it.
6. Ask the admin to require it. Do this only while `main` is green.

**Requirements**

- The job installs only what it needs and finishes within a minute.
- It never passes because information is missing. If the plan output is empty although planning should have run, it fails.

**Edge cases**

|Case|Handling|
|---|---|
|Draft pull request or `release/v*` branch: planning is skipped on purpose|Recompute the same condition in the job and pass with the message "not verified: draft or release branch". A draft cannot merge|
|Documentation-only change|Nothing optional is expected; the job passes and says so (E2)|
|Concurrency cancels the run|The job is cancelled too. A cancelled check does not satisfy the rule, and the newer run reports its own|
|A reusable workflow has inner failures|`needs.<job>.result` already covers all its inner jobs|
|A rerun of only the failed jobs|The job runs again, because it depends on them|
|Other pull requests are open when the rule is turned on|They need one new push or a rerun; announce this first|

**Commands**

```bash
bun test ./packages/tooling/test/selection/unit/ci-result.test.ts
bun packages/tooling/ci/affected-verification.ts --mode full --scope pr
```

**Acceptance criteria**

- `1.6-a`: AC2. A pull request with a deliberately failing test cannot be merged.
- `1.6-b`: a documentation-only pull request can be merged.
- `1.6-c`: AC1. Five `main` runs in a row pass without reruns.

**Result.** `CI result` runs on every pull request and push, and reports one line per job. A failing job, a missing plan and a job that should have run but did not each give exit code 1. `test-recordings`, added in step 1.3, is covered as well. The check is not required yet: tasks 5 and 6 follow after the merge.

First run on `main` after the merge: [51570689326](https://github.com/SpeedHQ/RaceIQ/actions/runs/51570689326), commit `08d13c338`, 30 minutes including queue time. Unit, tooling, integration (12 min 46 s), build and both desktop jobs passed. `test (recordings)` failed after 13 min 31 s, and `CI result` failed with it. That shows `1.3-b` on a real run. The cause was a test that made a file unreadable with `chmod 0`, which has no effect for root, the user on the CI runner. The test now uses a directory in place of the file.

State of the gate: `1.6-c` stands at 0 of 5 passing runs in a row. On the Unraid runner the in-memory test folder is not available: its Docker container may not mount one and has only 64 MB in `/dev/shm`, so integration tests use the disk there. Starting that runner with `--shm-size=4g` is enough; `ci/memory-temp-dir.ts` then picks `/dev/shm`. The slow disk exposed two faults in the live worker tests of #695, both fixed: six crash tests waited a fixed time instead of waiting until the lap's recording was published, and seven latency checks counted time in which the machine gave the worker thread no CPU as worker delay. The LMU latency check also caught a product fault: at session start the live worker decoded the fastest saved lap on its own thread for the input markers, which froze live telemetry for 0.5 to 1 s. The shared worker pool now decodes it. `1.6-a` and `1.6-b` need pull requests and a required check; the ruleset requires no status check yet.

**Validation.** S1, S2, S11.

**Rollback.** The admin removes the required check first; then revert the job. In the other order, every pull request would be blocked.

**Move on when** `1.6-a` to `1.6-c` hold. This is the gate for all of step 2.

---

# Step 2: quick speed wins

No product code moves in this step.

## 2.1 Reuse unit and integration results

**Goal.** A second push reruns only the packages whose inputs changed.

**Why.** The `test-suites` job restores a Turborepo cache but never saves one. The sampled logs show 1,332 test-task misses and no hits. `test:unit`, `test:tooling` and `test:integration` are already marked as cacheable in `turbo.json`.

**Prerequisites.** 1.6.

**A correction this step depends on.** Today `run-turbo.ts` also narrows each package to the files a change can reach, and puts a digest of that list (`RACEIQ_TEST_SELECTION_DIGEST`) into the cache key. Removing only the digest would be unsafe: a pass that ran some files would later count as a pass for all of them. So CI must stop narrowing by file at the same time. The cost is small, because sampled backend jobs already ran 144 of 147 integration files and 168 of 174 unit files.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/test/run-turbo.ts`, `selectsFiles`|False when `CI` is set, so CI runs whole packages. Local runs keep file selection and the digest|
|`.github/workflows/build-test.yml`, job `test-suites`|Save the cache after the tests; use a separate key per suite|
|`.github/actions/turbo-cache/action.yml`|Accept a `scope` input **(new)** so suites do not share a key; keep today's key when it is empty|
|`packages/tooling/test/selection/integration/run-turbo.test.ts`|Cover the CI and local behavior|

**Tasks**

1. Confirm in the Turborepo documentation that cached tasks store only successful runs, and how `--affected` works together with the cache.
2. List what each test task reads but does not declare as input: environment variables, files in other packages, and generated files. Compare the reads with the task inputs from `--dry=json`. Fix each gap by declaring the dependency (E23).
3. Turn off file selection in CI.
4. Add the scoped key: OS, architecture, Bun and Turborepo versions, suite, pull request number, commit and attempt. Restore from the same pull request first, then from `main`.
5. Save after the test step, even when some tests failed, but not when the job was cancelled. Failed tasks are not stored, so only passes are reused.
6. On `main`, run with `--force`, so tests always run but still refresh the cache for pull requests.
7. Print the number of cached and executed tasks in the job summary.

**Requirements**

- E2E stays uncached (`test:e2e` and `test:e2e:recordings` keep `"cache": false`).
- The cache never holds results from another operating system or Bun version.
- `RACEIQ_FIXTURES_DIR` still forces a run without cache, as today.

**Edge cases**

|Case|Handling|
|---|---|
|A test passes by luck and is cached|The same inputs reuse it on the pull request; the uncached `main` run exposes it (E24)|
|A test reads an undeclared file|Task 2 finds it; the `main` run is the safety net (E23)|
|Repository caches exceed GitHub's storage limit|Save only entries created or used in this run, and check total size after a week|
|A pull request from a fork|It can restore but may not save; it then simply runs everything|
|Time-dependent or random tests|They must not depend on the date; if one does, fix it, because a cached pass would hide the failure|

**Commands**

```bash
CI=true bun packages/tooling/test/run-turbo.ts test:unit --affected --dry=json
bun test ./packages/tooling/test/selection/integration/run-turbo.test.ts
```

**Acceptance criteria**

- `2.1-a`: AC19. A second push with a change in one package reports cache hits for unrelated packages.
- `2.1-b`: changing a file that a package reads causes a miss for it and its dependents.
- `2.1-c`: `main` runs report no reused test result.
- `2.1-d`: hit rate and saved minutes over 20 pull request runs are recorded in the plan.

**Result.** CI runs whole affected packages and saves passing results per suite and pull request, falling back to results from `main`; `main` itself still runs every test. An audit of undeclared reads found that the unit task of the LMU package ignored 16 of its 23 test files. That and the other gaps are now declared. Changing one shared test helper changes the hash of the four unit tasks that read it and of no other. A local run showed a miss, a hit on an unchanged rerun, and no reuse with `--force` or `RACEIQ_FIXTURES_DIR`. The time saved on real pull requests is not measured yet.

**Validation.** S19; the undeclared-read part of S22.

**Rollback.** Remove the save step. Without saved results, every run behaves as it does today.

**Move on when** `2.1-a` to `2.1-c` hold. `2.1-d` may finish later.

## 2.2 Start E2E and seeding earlier

**Goal.** E2E waits only for fast checks, and the seeded database is ready when it starts.

**Prerequisites.** 1.6, because a failed integration job must still make the run red.

**Files and symbols**

|File|Change|
|---|---|
|`.github/workflows/build-test.yml`, job `test-suites`|Split into `test-fast` **(new)** (unit, tooling) and `test-integration` **(new)** (integration, recordings), so jobs can depend on one without the other|
|`.github/workflows/build-test.yml`, jobs `playwright-e2e` and `visual-regression`|Depend on `plan`, `build`, `test` and `test-fast` only|
|`.github/workflows/seed-database.yml` **(new)**|The `seed-database` job moved out of `playwright-e2e.yml` as a reusable workflow|
|`.github/workflows/build-test.yml`, job `seed-database` **(new)**|Starts right after `plan` when `browser.seedDatabase` is true|
|`.github/workflows/playwright-e2e.yml`|New input `seed-ready` **(new)**; it calls the seeding workflow itself only when started on its own|
|`.github/workflows/playwright-e2e.yml`, job `browser-results`|Accept a seed prepared by the caller|
|`packages/tooling/ci/affected-verification.ts`, `verificationWorkflowRoots` and `verificationContractFiles`|Confirm that the new workflow file is found through `uses:` references|
|`packages/tooling/ci/ci-result.ts`|New job names|

**Tasks**

1. Move seeding into its own workflow without changing its cache key, so the existing cache stays valid.
2. Call it from `build-test.yml` after `plan`.
3. Split the suite job.
4. Change the conditions of the E2E and visual jobs.
5. Update `ci-result.ts` and its tests.
6. Search other workflows, such as `release.yml`, for uses of `playwright-e2e.yml` and check that they still seed.

**Requirements**

- Rows with server set `fresh`, `isolated` or `tunes-unseeded` do not need the seed. The existing `seed-ready` expression per row already handles that; the workflow must not make them wait.
- An integration failure still ends in a red `CI result`.

**Edge cases**

|Case|Handling|
|---|---|
|Integration fails while E2E runs|E2E finishes; the run is red (E3). The extra runner time is accepted|
|Seeding fails|Seeded rows are skipped and `CI result` names seeding; other rows still run|
|Seeding is selected but no row needs it|Same `seedDatabase` value as today, so this cannot happen|
|The E2E workflow is started by hand|It plans and seeds itself, as today|

**Commands**

```bash
bun test ./packages/tooling/test/selection/integration/affected-verification.test.ts
bun test ./packages/tooling/test/selection/unit/ci-result.test.ts
```

**Acceptance criteria**

- `2.2-a`: the first E2E job starts before integration finishes. Met in [51596296189](https://github.com/SpeedHQ/RaceIQ/actions/runs/51596296189): nine E2E jobs started at 16:17, and the last integration leg finished at 16:26.
- `2.2-b`: a pull request with only a broken integration test ends red.
- `2.2-c`: the median time from run start to the first E2E job, over ten runs, is recorded next to today's 22 minutes.

**Result.** E2E and visual checks wait only for the build, static checks, and unit and tooling tests. Seeding starts right after planning, with its cache key unchanged. `CI result` names integration and seeding as separate jobs, so a failure in either keeps the run red; unit tests cover both cases. E2E jobs also wait for seeding, because a reusable workflow cannot wait for a job of its caller. Start times on real pull requests are not measured yet.

**Validation.** S4.

**Rollback.** Restore the old `needs` lists. The separate seeding workflow can stay.

**Move on when** all three criteria hold.

## 2.3 Record E2E time per spec file

**Goal.** Runner planning uses real, current times per file.

**Why.** `e2e-project-timings.json` holds one number per project and is out of date. It lists `overlays` at 30 s; the measured median is 367 s.

**Prerequisites.** 1.4.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/ci/e2e-spec-timings.json` **(new)**|Seconds per feature and spec file, with source runs and date|
|`packages/tooling/ci/update-e2e-timings.ts` **(new)**|Reads Playwright JSON reports from finished runs and writes medians|
|`apps/e2e/playwright.config.ts`|Also write a JSON report per project|
|`.github/workflows/playwright.yml`|Upload the JSON report|
|`packages/tooling/ci/affected-verification.ts`, `readTimings`|Still reads the old file until step 2.5 replaces it|

**File format**

```json
{
  "source": "Median of <n> runs, <date>",
  "targetSecondsPerRunner": 450,
  "featureOverheadSeconds": 20,
  "seconds": { "race-strategy": { "stint-strategy.spec.ts": 354 } }
}
```

**Tasks**

1. Add the JSON report. Keep the existing reporters.
2. Write the updater. It takes run IDs, uses the median per file, and sorts keys so diffs stay small.
3. Fill the file from at least five finished runs with every feature selected.
4. Run the updater weekly from a scheduled workflow that opens a pull request. It never pushes to `main` directly.

**Requirements**

- Times are test durations without setup, like the numbers in the plan.
- A file with no recorded time counts as the median of its feature, or of all files if the feature is new.
- A recorded file that no longer exists is removed by the updater and is not an error for the planner.

**Edge cases**

|Case|Handling|
|---|---|
|A failed run|Ignore it; failed tests stop early and look fast|
|A renamed spec|Counts as new until the next update|
|One unusual run|The median absorbs it; at least three values are needed before a new file's time is written|

**Commands**

```bash
bun packages/tooling/ci/update-e2e-timings.ts --runs <id>,<id>,<id>
```

**Acceptance criteria**

- `2.3-a`: every spec file CI runs has a time or is reported as unknown.
- `2.3-b`: sums per feature are within 15% of the medians in the plan, or the difference is explained.

**Result.** The times come from the five newest successful pull request runs that ran every project. All 18 features are within 15% of the medians in the plan; the largest gap is `lap-replay` with 567 s instead of 605 s. A spec without a time is reported as unknown and still runs. Each runner uploads one JSON report. A weekly workflow proposes new times in a pull request; it has not run yet.

**Validation.** Unit tests for the updater with a saved report that contains a pass, a failure and a skipped test. S11.

**Rollback.** Delete the new files; nothing reads them yet.

**Move on when** both criteria hold.

## 2.4 Split `race-strategy` into three parts

**Goal.** The longest E2E row drops from about 23 minutes to about 11.

**Prerequisites.** 2.3.

**Planned parts**, balanced by the measured medians

|Part|Files|Seconds|
|---|---|---|
|1|`stint-strategy`, `strategy-backfill`, `baseline`|382|
|2|`race-plan-live`, `race-plan-optimizer`, `lmu-live-strategy`, `storage-failure`, `race-strategist`, `live-quick-plan`, `settings-ui`, `dialog`|382|
|3|`race-plan`, `strategy-recalculation`, `fuel-units`, `contract`, `auto-race-plan`, `tire-thresholds`, `planner-review-fixes`, `generation-evidence`|381|

The planner computes these from the timings file. They are not listed by hand. `stint-strategy.spec.ts` (354 s) fits in one part, so it does not need to be split first.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/ci/e2e-runner-plan.ts` **(new)**, `splitFeature` **(new)**|Divides a feature's spec files into parts, longest first|
|`packages/tooling/ci/affected-verification.ts`, `browserRows`|The `race-strategy` row becomes one row per part, with a file list|
|`packages/tooling/ci/affected-verification.ts`, type `Row`|Add `files`|
|`.github/workflows/playwright-e2e.yml` and `playwright.yml`|Pass the file list as input `spec-files` **(new)**|
|`packages/tooling/playwright-ci.ts`|Append the files to the Playwright command|
|`packages/tooling/test/selection/integration/affected-verification.test.ts`|Update row expectations|

**Tasks**

1. Write `splitFeature` with tests: each file appears exactly once, the result is always the same for the same input, and one long file gets its own part.
2. Add the file list to the rows, workflows and command.
3. Give each part its own row name, such as `race-strategy-1-of-3`. Names must match `^[a-z0-9-]+$`, which the receipt check requires.
4. Compare the tests listed by all parts together with the tests listed by the whole project.

**Requirements**

- Playwright's own `--shard` is not used here; it balances by number of tests.
- File names are passed as arguments, never pasted into shell text.

**Edge cases**

|Case|Handling|
|---|---|
|Some files compile their own server or use a file name with the process ID, such as `stint-af9-lmu-<pid>`|Each part has its own runner, so files cannot collide. Check that each part still builds what it needs|
|Files that share one server within a group (`stint-strategy`, `lmu-live-strategy`, `strategy-recalculation`)|A file is never divided, so the group stays together|
|A new spec without a time|It gets the median and still lands in exactly one part|
|Only one part is needed because files were removed|The row keeps the plain name `race-strategy`|

**Commands**

```bash
bun test ./packages/tooling/test/selection
cd apps/e2e && bun ../../packages/tooling/playwright-ci.ts test --list --project=race-strategy
```

**Acceptance criteria**

- `2.4-a`: AC16 for `race-strategy`. The parts together run each of its 80 tests exactly once.
- `2.4-b`: the slowest part has a median job time of 12 minutes or less over five runs.

**Result.** `race-strategy` runs as three rows of about 370 s of test time each. Listing the parts gives every one of the project's 78 tests exactly once; it was 80 before step 2.6 moved two to integration tests. The launcher ran exactly the two files it was given in a real browser run, and refuses a file without tests. The job time (`2.4-b`) needs five CI runs.

**Validation.** S3, S16 with `race-strategy` instead of `lap-replay`.

**Rollback.** Return one row for `race-strategy`.

**Move on when** both criteria hold.

## 2.5 Run every feature separately on nine runners

**Goal.** Each feature has its own process, server, database and result. When everything is selected, they fit on about nine runners.

**Prerequisites.** 2.3 and 2.4.

**Layout when everything is selected.** Modeled with up to 450 s of work per runner, 20 s per feature start and 125 s of fixed setup.

|Runner|Runs|Modeled min|
|---|---|---|
|1|`race-strategy` part, Tunes|9.5|
|2|`race-strategy` part, `cars-catalogue`|9.4|
|3|`race-strategy` part, Experiments|9.2|
|4|`overlays`, `settings`|9.6|
|5|`lap-replay` part, Compare|9.5|
|6|`lap-replay` part, Home|9.1|
|7|`game-lmu`, Live|9.5|
|8|Analyse, Routes, `session-analyse`|9.6|
|9|`tracks-catalogue`, `sessions-page`, fresh install, `setups`|6.8|

Real jobs use about 15% more time than this model, so expect the slowest runner at about 11 minutes. The planner computes the layout; it is not fixed.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/ci/e2e-runner-plan.ts`, `planRunners` **(new)**|Takes selected features and timings, returns runners with their features, files and time limits|
|`packages/tooling/ci/run-feature-e2e.ts` **(new)**|Runs the features of one runner one after another, each as a separate Playwright process|
|`packages/tooling/ci/e2e-project-inventory.ts`|Remove `sequentialImportSpecs` and the `seeded-imports` entry; add `game-lmu` to the features; keep the rest until step 5.4|
|`apps/e2e/config/projects.ts`, `createProjects`|Remove project `seeded-imports`; add project `game-lmu`; make reassigned specs run last within their feature|
|`packages/tooling/ci/affected-verification.ts`|Replace `browserRows`, `seededShardCount`, `readTimings` and `CI_E2E_WORKERS_PER_SHARD` with `planRunners`|
|`packages/tooling/ci/e2e-project-timings.json`|Deleted|
|`apps/e2e/turbo.json`|`browser:seeded-imports:impact` is replaced by inputs on the new owners|
|`.github/workflows/playwright.yml`, `playwright-e2e.yml`|One job per runner; run `run-feature-e2e.ts`; upload one receipt per feature or part|
|`packages/tooling/ci/ci-result.ts`|Read receipts and print one line per feature|
|`packages/tooling/run-browser-verification.ts`, `packages/tooling/test/selection/integration/affected-verification.test.ts`, `packages/tooling/package.json`|Follow the inventory and planner changes|
|`apps/e2e/README.md`, `docs/contributing/e2e-testing.md`, `docs/adr/0016-task-level-affected-verification.md`|Describe the new layout|

**Where the `seeded-imports` specs go**

|Spec|New owner|Seconds|
|---|---|---|
|`packages/game-lmu/test/e2e/browser/**`|`game-lmu`|about 265|
|`seeded/analyse/core-flow.spec.ts`|Analyse|11|
|`seeded/settings/storage.spec.ts`|`settings`; the file moves to `packages/settings/test/e2e`|11|
|`seeded/dev-tools/server-import.spec.ts`|Live|4|

They run last in their feature, one at a time, because they change shared data.

**Receipt per feature or part**

```json
{
  "feature": "lap-replay",
  "part": 1,
  "parts": 2,
  "status": "passed",
  "tests": 41,
  "passed": 41,
  "seconds": 266,
  "files": ["analyse/workspace.spec.ts"]
}
```

`status` is `passed`, `failed`, `timed-out` or `not-started`.

**Tasks**

1. Write `planRunners` and its tests: every selected file once, no runner above the target unless one file is longer, the same result for the same input.
2. Reassign the four groups of specs. Run each new owner alone on a fresh seeded database first.
3. Run every feature alone on a fresh database and fix hidden dependencies between features (E17).
4. Write `run-feature-e2e.ts`. For each feature, in order:
   1. Create an empty data directory and copy the seeded database into it.
   2. Start Playwright with the feature's server set, projects, files and its own output directory.
   3. Enforce the time limit.
   4. Stop the server and check that its ports are free.
   5. Write the receipt.
   6. Continue with the next feature, even after a failure.
5. Exit with an error if any feature did not pass.
6. Switch the planner, workflows and result job in one pull request.
7. Compare the complete test list before and after the switch.
8. Remove the old timings file and update the documents.

**Requirements**

- One worker per feature, as today (`PW_WORKERS=1`).
- The runner job's name lists its features, so the pull request page shows where each one ran.
- The time limit per feature is three times its recorded time, but at least 5 minutes. The job limit stays 30 minutes.
- `bun run test:e2e --affected` keeps working locally, including reuse of earlier local passes.

**Edge cases**

|Case|Handling|
|---|---|
|Playwright empties its output directory when it starts|Each feature gets its own directory, or the second feature would delete the first one's traces|
|The seeded data directory lies inside `test-results` by default|Set `PW_SEEDED_E2E_DATA_DIR` per feature, outside the output directory|
|A server survives a feature|Kill the process tree; if a port is still in use, mark the next feature `not-started` and fail (E19)|
|File arguments could also filter the `seeded-setup` project|Check that the startup project still runs when files are listed; if not, pass projects and files in separate steps|
|Features on one runner need different server sets|Allowed; each process sets its own|
|One file is longer than the target|It gets a runner of its own and the planner prints a warning (E12)|
|A receipt is missing|`CI result` fails and names the feature (E18)|
|A runner is out of disk space|Delete each feature's data directory after its receipt is written; keep traces|
|The number of runners changes between runs|Only `CI result` is required (E16)|
|The queue grows|Raise `targetSecondsPerRunner`. 600 s gives seven runners, with the slowest at about 12 min in the model (E11)|

**Commands**

```bash
bun test ./packages/tooling/test/selection
bun run test:e2e --affected
bun packages/tooling/ci/affected-verification.ts --mode full --scope pr
```

**Acceptance criteria**

- `2.5-a`: AC13. No `seeded-shard-N` or `seeded-imports` row remains.
- `2.5-b`: AC16 for every split feature.
- `2.5-c`: the list of executed tests is identical before and after.
- `2.5-d`: AC7 and AC15 over 20 runs.

**Result.** A full plan packs the features onto nine runners. Each feature or part has its own Playwright process, server, database, time limit and receipt, and `CI result` names a feature that failed or left no receipt. The `seeded-imports` specs moved to their owners. The list of 434 tests is identical before and after, apart from the one moved file. Experiments and `settings` ran in a real browser through the new runner on one Windows machine. The other features have not run alone on a fresh database yet, so hidden dependencies between them (E17) show first in CI. Runner times (`2.5-d`) need CI runs, and the revert has not been rehearsed.

**Validation.** S12, S13, S14, S16, S17.

**Rollback.** Revert the switch pull request (task 6). The moved specs keep their new owners, because the old planner can run them there after the revert is adjusted. Test this revert on a branch before merging the switch.

**Move on when** `2.5-a` to `2.5-c` hold and `2.5-d` has at least five runs with no value above the limit.

## 2.6 Remove duplicate recording replays

**Goal.** Each recording is replayed as often as its assertions need, and no more.

**Prerequisites.** 1.6. The three files below take 494 s, 41% of integration test time.

**What each file does today**

|File in `apps/backend/test`|Seconds|Behavior|
|---|---|---|
|`routes/engineer-recording-presets.test.ts`|214|For each of 7 presets, replays through the normal route and compares with the streaming route. F1 skips the comparison because of memory. Forza runs both routes twice, which also checks that a repeated run gives the same result. It also asserts Forza fuel and pit events, F1 packet counts and F1 pace evidence|
|`live-engineer/callout-baselines.test.ts`|151|Replays every preset in CI and compares events and spoken callouts with stored baselines|
|`live-engineer/multi-game-callouts-replay.test.ts`|129|Replays recordings from 7 games and checks specific callouts|

**Files and symbols**

|File|Change|
|---|---|
|`routes/engineer-recording-presets.test.ts`, `replay` and `trace`|Compare routes on the shortest preset only; keep the repeated-run check there|
|`live-engineer/callout-baselines.test.ts`|Replay the frozen `ac-evo-multi-lap` preset once and share the result between its tests|
|`apps/backend/scripts/live-engineer/write-callout-baselines.ts`, `buildReplaySnapshots`|Return what the moved Forza and F1 assertions need, if it does not already|
|`live-engineer/multi-game-callouts-replay.test.ts`|Stop each replay at the last frame its assertion needs|
|`runtime/ac-evo-free-roam-visit.test.ts`, `session-capture/f1-rewind-live.test.ts`, `runtime/ac-evo-time-attack.test.ts`|Find the shortest prefix that still shows the event|
|`packages/race-strategy/test/e2e/baseline.spec.ts`, `generation-evidence.spec.ts`|Convert to Bun integration tests in `packages/race-strategy/test/integration`; neither uses a page|

**Tasks**

1. Time each preset alone and pick the shortest for the route comparison.
2. Before changing anything, write down three faults and check which test catches each one today:
   - the streaming route drops the last event;
   - the second replay in one process keeps state from the first;
   - one game's route handler returns no evidence for a candidate.
3. Move the Forza fuel and pit assertions and the F1 packet and pace assertions next to the baseline replay.
4. Reduce the route comparison to one preset.
5. Apply the three faults again. If one is no longer caught, restore the smallest check that catches it. The third fault may need a cheap per-game route check that does not replay a whole recording.
6. Share the AC Evo replay.
7. For the trimmed recordings, compare all events in the kept window between the full and the trimmed replay.
8. Convert the two specs and prove with one fault each that the new tests catch what the old ones did.

**Requirements**

- Fixtures stay unchanged; trimming happens while reading.
- Assertions keep their exact expected values, except frame counts that describe the whole recording. Those stay on a full replay.
- Every removed replay has a ledger entry with the fault and the test that catches it.

**Edge cases**

|Case|Handling|
|---|---|
|A trimmed recording starts too late and misses warm-up|Trim only the end, never the start (E9)|
|A behavior appears only at the end, such as the end of a session|Keep the full replay for that assertion|
|The Forza preset simulates fuel use, unlike the others|If the simulation has its own code path in the stream route, keep the comparison for it too|
|F1 needs several GB per replay|Never run two F1 replays in one process|

**Commands**

```bash
CI=true bun test --timeout 1200000 ./apps/backend/test/integration/live-engineer/callout-baselines.test.ts
bun test --timeout 600000 ./apps/backend/test/integration/routes/engineer-recording-presets.test.ts
bun packages/tooling/test/run-suite.ts integration --package @raceiq/race-strategy
```

**Acceptance criteria**

- `2.6-a`: AC10 for every removed replay.
- `2.6-b`: the time of the changed files before and after is recorded. The target is at least 250 s less in total.
- `2.6-c`: stored baselines are unchanged.

**Result.** The route comparison went from 366 s to 6 s and the free-roam visit file from 90 s to 45 s, measured on one Windows machine; the baseline replay stayed at about 110 to 125 s. That is about 405 s less, against a target of 250 s, and the stored baselines are unchanged. The route file now replays only the AMS2 preset (0.8 s), four times. Both routes call the same replay function for every game, so more games there proved nothing extra. The Forza fuel and F1 pace checks moved to the baseline replay. The two free-roam tests share one replay.

The route test catches all three faults: a stream that drops the last event, a second replay that keeps state, and a route that returns no evidence. The converted strategy tests take 21 s without a browser build and fail when history changes are no longer published, and when the evidence window takes six sessions instead of five.

The other recordings were not trimmed. The callout replays assert that a call happens at most once in the whole recording, the time attack run is judged by what follows its finish, and the F1 rewind file already stops at lap 4.

**Validation.** S7.

**Rollback.** Each file is its own commit and can be reverted alone.

**Move on when** `2.6-a` and `2.6-c` hold. If the 250 s target is missed, record why and continue.

## 2.7 Split integration over three runners

**Goal.** No integration job takes longer than 7 minutes at the median.

**Prerequisites.** 2.1 for cache keys and 2.6 so that the balance is based on the reduced work.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/test/integration-timings.json` **(new)**|Seconds per integration test file|
|`packages/tooling/test/suite-legs.ts` **(new)**, `assignLegs` **(new)**|Assigns every file to one leg, longest first; the same input always gives the same result|
|`packages/tooling/test/run-suite.ts`, `selectFiles`|Keep only the files of `RACEIQ_TEST_LEG` **(new)**, such as `2/3`|
|`turbo.json`, task `test:integration`|Add `RACEIQ_TEST_LEG` to `env` and the timings file to `inputs`|
|`.github/workflows/build-test.yml`, job `test-integration`|Matrix of three legs|
|`packages/tooling/ci/update-integration-timings.ts` **(new)**|Reads Bun's JUnit report|

**Tasks**

1. Record per-file times in CI with Bun's JUnit reporter.
2. Write `assignLegs` with tests: each file in exactly one leg, across all packages together.
3. Reserve leg 1 for whole-recording replays; divide the rest over legs 2 and 3. If leg 1 finishes far earlier, let it take other files too.
4. Add the leg to the cache key.
5. Keep two processes per runner (`raceiq.integrationShards` in `apps/backend/package.json`).
6. Fail a leg when a child process is killed, and print the file it was running.

**Requirements**

- Without `RACEIQ_TEST_LEG`, `run-suite.ts` runs every file, as today.
- A package with no files in a leg finishes at once with success.

**Edge cases**

|Case|Handling|
|---|---|
|A new file has no time|It counts as the median and is reported (E5)|
|The timings file changes|All legs get new cache keys once; accepted|
|A leg runs out of memory|Lower that leg to one process; do not add processes (E4)|
|Two test files write to the same place|`run-suite.ts` already gives each process its own `DATA_DIR`|
|A leg selects no files because of affected selection|Success, with a message|

**Commands**

```bash
RACEIQ_TEST_LEG=1/3 bun packages/tooling/test/run-suite.ts integration --package @raceiq/backend
bun run test:integration
```

**Acceptance criteria**

- `2.7-a`: AC7 for integration over ten runs.
- `2.7-b`: the three legs together run each file exactly once.
- `2.7-c`: no job is killed in five consecutive runs of every leg.

**Result.** Integration runs in three legs, balanced by times from ten `main` runs; the files shortened by step 2.6 use new local times. Together the legs run each of the 233 files exactly once, which a test checks over the real lists. Unlike task 3, the whole-recording replays are spread instead of reserved for leg 1: two processes per runner would otherwise replay two F1 recordings at once. A leg runs one file per process, so a killed process names its file. Job time and memory (`2.7-a`, `2.7-c`) still have to be measured in CI.

**Validation.** S9.

**Rollback.** Set the matrix back to one leg.

**Correction.** Until 2026-12-25 the workflow set `RACEIQ_TEST_LEG` and `RACEIQ_TEST_REPORT_DIR` on the static check job instead of the suite jobs. Every leg ran the whole integration suite, and no run stored test times. In the first green `main` run ([51818353368](https://github.com/SpeedHQ/RaceIQ/actions/runs/51818353368)) the legs took 11.0, 13.5 and 13.4 minutes. The variables are now on the suite jobs, and a test checks that every leg gets its part. In the first run with it ([51827068805](https://github.com/SpeedHQ/RaceIQ/actions/runs/51827068805)) the legs took 5.5, 5.1 and 3.7 minutes and together ran 2,292 tests: the 2,291 from before and the new check. All 335 files now have a measured time from that run. Criteria `2.7-a` to `2.7-c` count from that change.

**Move on when** all three criteria hold.

## 2.8 Cut fixed setup time

**Goal.** Reduce the roughly 125 s that each E2E runner spends outside tests, and stop recapturing unchanged base screenshots.

**Prerequisites.** 2.5.

**Files and symbols**

|File|Change|
|---|---|
|`.github/workflows/playwright.yml`|Remove or shorten the slowest steps|
|`.github/workflows/pr-screenshots.yml`, `pr-visuals.yml`|Cache base captures|
|`packages/tooling/ci/screenshot-cache-key.ts` **(new)**|Hash of everything that can change a base screenshot|

**Tasks**

1. Measure each setup step over ten runs: checkout, dependency restore, build download, browser install, database download, upload.
2. Take the largest step first. Stop when the next one saves less than 5 s per runner.
3. For base screenshots, build a cache key from the base commit's client sources, renderer and browser versions, screenshot specs, fonts, seed key and runner image.
4. Reuse base captures on a hit. On a miss, capture as today and save.

**Requirements**

- A wrong hit would show false or missing differences. If an input cannot be listed reliably, use the base commit itself as part of the key.
- Head screenshots are never cached.

**Edge cases**

|Case|Handling|
|---|---|
|The base capture partly failed|Do not save it|
|A page exists only on the head revision|`expectBranchFeature` handles it as today|
|The runner image changes its fonts|The image version is part of the key|

**Commands**

```bash
bun run screenshots --grep <case-name>
```

**Acceptance criteria**

- `2.8-a`: before and after times per step are recorded.
- `2.8-b`: a run with cached base captures gives the same comparison as a run without.

**Result.** E2E runners spend a median of 118 s outside the tests (88 jobs from 10 runs): build download 20 s, dependency cache 18 s, checkout 14 s, seeded database download 13 s, Node setup 8 s, test listing 5 s. No step was changed yet.

The cache for base screenshots was written and then dropped. Over the last 20 pull request runs a safe key would have hit 0 times. Only a key of the base commit alone hit, 7 times, and it could show false differences. `2.8-b` therefore no longer applies.

**Validation.** S25.

**Rollback.** Remove the cache steps.

**Move on when** both criteria hold. Later steps do not depend on this one.

## 2.9 Move unit tests from commit to push

**Goal.** Commits are quicker, and broken unit tests are still caught before they leave the machine.

**Prerequisites.** 1.6, so pull requests cannot merge with a broken unit test.

**Files and symbols**

|File|Change|
|---|---|
|`lefthook.yml`|Remove `unit tests` from `pre-commit`; add a `pre-push` section with it|
|`AGENTS.md`, `docs/contributing/development.md`|Describe the hooks as they are|

**Tasks**

1. Move the job. It keeps running `bun run test:unit`, which already uses `--affected`.
2. Keep locale keys, both catalogs, typecheck, shard check and lint on commit.
3. Check that the Fallow check before commit and push still runs alongside it.
4. Measure commit and push time before and after on one Windows and one macOS machine.

**Requirements**

- `--no-verify` is not suggested anywhere.

**Edge cases**

|Case|Handling|
|---|---|
|Pushing a tag or deleting a remote branch|The affected range is empty, so nothing runs|
|A first push of a branch without upstream|`run-turbo.ts` compares with `main`, as today|
|Pushing documentation only|Keep the `code_inputs` file filter, using the files being pushed|

**Commands**

```bash
bunx lefthook run pre-commit
bunx lefthook run pre-push
```

**Acceptance criteria**

- `2.9-a`: a commit runs no unit tests; a push with a broken unit test is stopped.
- `2.9-b`: times before and after are recorded.

**Result.** A push with a broken unit test is stopped in 6 s, a push without code changes skips the job, and a commit runs no unit tests. On Windows the unit tests took 59 s of a 65 s commit; that time now falls on the push. macOS is not measured.

**Validation.** S26.

**Rollback.** Move the job back.

**Move on when** `2.9-a` holds.

## 2.10 Run E2E on `main`

**Goal.** `main` runs every feature, so anything a pull request skipped by mistake is found soon after merging.

**Prerequisites.** 2.5. Before that, a full E2E run costs more and does not name the broken feature.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/ci/affected-verification.ts`, `Scope` and `scopedJobs`|The `non-pr` scope gets the browser runners and the seed, but no visual comparison, benchmark or native WebGPU|
|`packages/tooling/test/selection/integration/affected-verification.test.ts`|Update the `non-pr` expectations|
|`.github/workflows/build-test.yml`|Check the concurrency group for `main`|

**Tasks**

1. Change the scope rules and tests.
2. Stop newer `main` pushes from cancelling a running `main` verification. Today `cancel-in-progress` is true for every branch, and 10 of the last 40 `main` runs were cancelled. Let one run finish and keep only the newest waiting run.
3. When a `main` run fails, open or update one issue that names the failed features and the range of commits since the last pass.

**Requirements**

- `main` uses no cached test results.
- Pull requests still cancel their older runs.

**Edge cases**

|Case|Handling|
|---|---|
|Many merges in a short time|Waiting runs are replaced by the newest; the failure issue lists all commits in between|
|`main` fails because of a flaky test|Handle it as in step 1.4; do not rerun until it passes|
|Runner queue grows for pull requests|Watch p90 queue time (AC15). If it exceeds the limit, run E2E on `main` on a schedule instead of on every merge|

**Commands**

```bash
bun packages/tooling/ci/affected-verification.ts --mode full --scope non-pr
```

**Acceptance criteria**

- `2.10-a`: a `main` run includes every feature and reports each by name.
- `2.10-b`: five `main` runs in a row finish without being cancelled by a newer push.

**Result.** A push to `main` plans every feature and the seed, without visual comparison, benchmark or native WebGPU. A running `main` verification is no longer cancelled; only the newest push waits behind it. A failed `main` run opens one issue, or updates the open one, with the failed jobs and features and the commits since the last pass. Both criteria need runs on `main`.

**Validation.** S11, S20.

**Rollback.** Restore the old scope rules.

**Move on when** both criteria hold.

**Checkpoint after step 2.** Collect 20 finished pull request runs that include E2E. Compare with AC5, AC6, AC7 and AC15, and write the numbers into the plan before starting step 4.

---

# Step 3: test tiers

## 3.1 Write the tier rules and the ledger

**Goal.** Everyone can tell which tier a test belongs to, and every existing file has a target.

**Prerequisites.** 1.5.

**Files and symbols**

|File|Change|
|---|---|
|`docs/contributing/testing.md` **(new)**|The tier table from the plan, with one good and one bad example per tier|
|`AGENTS.md`, section Testing; `docs/README.md`|Link to it|
|`docs/plans/test-tier-ledger.csv` **(new)**|One row per test file|
|`packages/tooling/test/tier-scan.ts` **(new)**|Suggests a tier from imports and API use, to fill the ledger|

**Ledger columns:** `file`, `current_suite`, `target_tier`, `lane`, `target_owner`, `median_seconds`, `reason`, `verdict`, `fault`, `caught_by`.

**Tasks**

1. Copy the tier criteria from the plan into the guide. The guide becomes the source; the plan links to it.
2. Write the scan. It looks for database, process, server, socket, recording, file-writing, real-timer and `mock.module` use, including through local helper files.
3. Fill the ledger for all 927 files.
4. Review by hand: every file the scan wants to move, every file over its time budget, and all 45 tooling files.
5. Fill `verdict` only in step 7.

**Requirements**

- The scan suggests; a person or reviewer decides. `reason` says what the test does, not that the scan said so.

**Edge cases**

|Case|Handling|
|---|---|
|A file mixes tiers|List it once with verdict "split" and name the parts (E6)|
|A test uses only a type from a database package|Not an integration signal; ignore type-only imports|
|`game-acc` broadcast files show no I/O but cover a socket client|Read them; if the socket is faked in memory, they are unit tests|

**Commands**

```bash
bun packages/tooling/test/tier-scan.ts --write docs/plans/test-tier-ledger.csv
```

**Acceptance criteria**

- `3.1-a`: each tracked test file has exactly one ledger row.
- `3.1-b`: no row has an empty `target_tier`, `target_owner` or `reason`.

**Result.** The tier rules live in `docs/contributing/testing.md`, and the plan links to them. The ledger covers all 952 test files: 500 have target unit, 287 integration `core`, 39 `recording` and 126 `browser`. 29 files mix tiers and are marked `split`. No existing file moves to smoke as a whole. Lanes of replay files without a measured time stay provisional until step 3.3.

**Validation.** Compare the ledger with the file list from step 1.5.

**Rollback.** Documentation only; revert.

**Move on when** both criteria hold.

## 3.2 Let the folder decide the tier

**Goal.** No list names individual test files. The folder alone decides where a test runs.

**Prerequisites.** 3.1 and 2.7.

**Target folders in each workspace**

|Folder|Task|Lane|
|---|---|---|
|`test/unit`|`test:unit`|Unit|
|`test/integration`|`test:integration`|Integration core|
|`test/recording`|`test:recording` **(new name for `test:e2e:recordings`)**|Integration recording|
|`test/e2e`|`test:e2e`|Integration browser|
|`apps/e2e/tests/smoke`|`test:smoke` **(new)**|Smoke|
|`test/support`, `test/fixtures`|None|Helpers|

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/test/owners.ts`|Replace `SUITES` and `readSuiteFiles` with a folder lookup|
|`packages/tooling/test/run-suite.ts`|Use the lookup|
|`packages/tooling/test/check-shards.ts`|Becomes a tier check: each test file must be in a tier folder|
|`packages/tooling/test/turbo-inputs.ts`|Deleted at the end|
|`packages/tooling/test/run-turbo.ts`|Stop generating a root `turbo.json`|
|`turbo.json`|Each test task lists its folder, `test/support` and `test/fixtures` as inputs|
|70 `*-files.txt` manifests: 36 unit, 17 integration, 9 recording, 8 tooling|Deleted, one workspace at a time|
|`package.json`, `lefthook.yml`, workflows, `AGENTS.md`, `packages/test-fixtures/README.md`, `packages/tooling/README.md`, `apps/e2e/turbo.json`, `packages/game-ams2/turbo.json`, `packages/game-lmu/turbo.json`|Remove references to manifests, `test:tooling` and `test:e2e:recordings`|

**Tasks**

1. Let the lookup accept both forms: the manifest if there is one, the folders otherwise. This allows one workspace per pull request.
2. Move one small workspace first and compare test counts, selected tasks and cache behavior.
3. Move the others, one workspace per commit. Keep `apps/backend` for last, because step 6.1 moves many of its files away.
4. In this step a file keeps its current suite, except `tooling` files, which go to unit or integration by their ledger row. Wrong tiers are corrected in 3.3.
5. Remove the `tooling` suite from scripts, `turbo.json` and workflows when it is empty.
6. Remote fixtures stay out of the inputs. Declare `packages/test-fixtures/remote-fixtures.json` as an input for tests that need them, so a new pin causes a rerun.
7. Delete the manifest support and `turbo-inputs.ts`.

**Requirements**

- `git mv`, so history stays readable.
- Relative imports and fixture paths are updated in the same commit.
- No task name has two meanings during the change; the old names are removed in the last pull request of this step.

**Edge cases**

|Case|Handling|
|---|---|
|Tests depend on the order of the manifest|Run each moved file alone and with its suite before merging (E7)|
|Snapshot or fixture paths contain the test path|Move them together with the file|
|Disabled owners `game-lmu` and `game-ams2` have nested test packages|Keep the nested package as owner; its folders follow the same rule|
|Recording fixtures committed at `packages/game-*/test/fixtures` are listed in `.gitignore` and the raceiq-fixtures repository|Do not move them|
|A pull request adds a test to a moved workspace in the old place|The tier check fails and names the right folder|
|Windows paths longer than 260 characters|Check the longest new path; shorten folder names if needed|

**Commands**

```bash
bun run test:shards
bun packages/tooling/test/run-suite.ts all --package <workspace>
bun packages/tooling/test/run-turbo.ts test:unit --dry=json
```

**Acceptance criteria**

- `3.2-a`: AC11 for every workspace.
- `3.2-b`: no `*-files.txt` manifest and no generated Turborepo config remain.
- `3.2-c`: a new test file in a tier folder runs in CI without any other change.
- `3.2-d`: changing a unit test does not rerun the integration task of the same package.

**Result.** Done. Every workspace keeps its tests in tier folders, the manifests and `turbo-inputs.ts` are gone, and the suites are `unit`, `integration` and `recording`. The move happened in three parts: eight small workspaces, seventeen more, and the last sixteen (`apps/backend`, `apps/client`, `frontend-contract-tests`, `tooling`, the games, live engineer and telemetry packages) in one change, without waiting for open pull requests. A pull request that still has a test in the old place gets the target folders from the shard check when it merges `main`.

- `3.2-a`: the repository had 844 test files before the last part and has 844 after it. Every file kept its suite; the 41 `tooling` files went to their ledger tier (27 integration, 14 unit).
- `3.2-b`: no manifest and no generated `turbo.json` remain. The task inputs are static. An integration leg also hashes the list of all integration files, because the split between runners depends on it.
- `3.2-c`: `file-selection.test.ts` and `test-shards.test.ts` add a file to a folder and expect it to be selected and counted.
- `3.2-d`: a Turborepo dry run after a change to a unit test of `lap-replay` changes only `@raceiq/lap-replay#test:unit`, and a new integration test leaves the unit hash alone.

The dry run also showed that CI ran the tests of `game-lmu` and `game-ams2` twice: once for the nested test package and once for a wrapper task in the package around it. The wrapper tasks are gone; the nested packages still run every test.

**Validation.** S10, S15, first part of S21.

**Rollback.** One workspace at a time, because the lookup accepts both forms until task 7. After task 7, revert that pull request first.

**Move on when** all four criteria hold.

## 3.3 Move misfiled tests

**Goal.** Every test is in the tier that its ledger row names.

**Prerequisites.** 3.2.

**Files.** The candidates from the first audit; the ledger decides.

|From|To|Files|
|---|---|---|
|Unit|Integration|About 40, including `runtime/database-write-coordination`, `runtime/worker-sql`, `runtime/http-access-compiled`, `db/migrations/runner-idempotence`, `lap-replay` `evo-scene-selection` and `f1-scene-routes`, `telemetry-processor` `batch`, `capture-splitting` `cancellation`|
|Integration|Unit|About 22, including 13 files in `live-engineer-core/test/race-events`, `runtime/update-check`, `runtime/release-feature-flags`, `tracks/model/track-turn-counts`, `game-ac-evo` `ac-evo-carsetup-knobs`|
|Unit, too slow|Shrink, or move to integration|`tracks/ac-evo-corridor-orientation` (14.7 s), `racing-line-confidence` (7.4 s), `racing-line-solve` (5.0 s)|

**Tasks**

1. Move files in groups by owner, at most about 20 per pull request.
2. Split files that mix tiers. The pure part stays in unit.
3. For the three slow files, first try a smaller input that still triggers the same behavior. Prove it with a fault, as in step 7. Move the file only if that is not possible.
4. Run each moved file alone, with its new suite, and with unit parallelism if it became a unit test.

**Requirements**

- Assertions do not change, except for splitting.

**Edge cases**

|Case|Handling|
|---|---|
|A test passed only because the integration preload opened the database|It really is an integration test; correct its ledger row|
|A new unit test fails in parallel with others|Remove the shared state; do not move it back without a reason in the ledger|
|A moved test runs on Linux only|Say why in the test, or fix it (E10)|

**Commands**

```bash
bun packages/tooling/test/run-suite.ts unit --package <workspace>
bun packages/tooling/test/run-suite.ts integration --package <workspace>
```

**Acceptance criteria**

- `3.3-a`: AC11.
- `3.3-b`: for every file, the folder equals the ledger's `target_tier` and `lane`.

**Validation.** S10.

**Rollback.** Per pull request.

**Move on when** both criteria hold.

**Result.** Done in one pull request instead of groups, because the ledger already named each target. 109 files moved, and 27 files that mixed tiers became a unit file and an integration file. The 871 files are now 528 unit, 311 integration and 32 recording, with no test lost. Seven whole-recording replays, such as `callout-baselines`, stay in `integration` although they replay recordings: the recording lane does not run on pull requests, so a move would weaken them; their ledger lane is now `core`. `pipeline-live-issues` and one iRacing projection test were unit tests that passed only because another file had opened the database, so they went to integration. `racing-line-confidence` and `racing-line-solve` moved to integration. `ac-evo-corridor-orientation` keeps every track and station but asserts once at the end instead of 217,000 times; it still fails when the side is flipped or missing.

## 3.4 Enforce the unit rules

**Goal.** A unit test that opens a database, server or process fails and says why.

**Prerequisites.** 3.3, otherwise the guard fails on known misfits.

**Files and symbols**

|File|Change|
|---|---|
|`packages/tooling/test/unit-guard.ts` **(new)**|Bun preload that replaces the forbidden calls with an error|
|`packages/tooling/test/run-suite.ts`, `runFiles`|Load the guard for unit runs, before the package's own preloads|
|`packages/backend-core/runtime/test-preload.ts` and `test-data-dir.ts`|Keep skipping database setup when `RACEIQ_UNIT_TESTS` is `1`|
|`docs/contributing/testing.md`|Explain the error and what to do|

**Forbidden in unit tests:** `Bun.serve`, `Bun.listen`, `Bun.connect`, `Bun.udpSocket`, `Bun.spawn`, `Bun.spawnSync`, `node:child_process`, `node:net` and `node:dgram` servers, `fetch` to a real address, opening SQLite or libSQL, and writing files.

**Tasks**

1. Build the guard. Each error names the call, the test file and the right folder, for example: `Bun.spawn is not allowed in unit tests. Move this file to test/integration.`
2. Run all unit tests with the guard in report-only mode and fix or move what it finds.
3. Turn on errors.
4. Add the time budget: report files over 1 s and the total over 90 s in the job summary. Do not fail on time, because CI machines vary.
5. Reject `mock.module` in unit files with a static check, because module mocks leak between files.

**Requirements**

- The guard adds less than 50 ms per process.
- It covers calls made by product code, not only by the test itself.

**Edge cases**

|Case|Handling|
|---|---|
|A module opens a resource when it is imported|The guard reports it. Make the product module open it on first use, in its own pull request, or move the test|
|A test installs its own fake for `fetch`|Allowed; the guard blocks only the real one|
|A library writes a temporary file|Report it; allow it only through a named exception with a reason|
|Worker threads do not load the preload|Creating a `Worker` is forbidden in unit tests too|

**Commands**

```bash
bun run test:unit
bun test ./packages/tooling/test/unit/unit-guard.test.ts
```

**Acceptance criteria**

- `3.4-a`: AC8 on Linux and Windows.
- `3.4-b`: all unit tests pass with the guard.

**Validation.** S5, second half.

**Rollback.** Remove the preload from `runFiles`.

**Move on when** both criteria hold.

**Result.** Done. `unit-guard.ts` runs first in every unit process and replaces the forbidden calls. A violation also fails the test when product code catches the error. The report-only run found 11 files. Two went to integration in step 3.3. Two were split, `f1-scene-geometry` for its worker and `generate-lap-analysis` for its diagnostics archive, and `live-pipeline-capture-prefix` moved. Three read the driver's own API keys from the Windows credential store and now use a fake. The rest only wrote default settings, so the runner now provides an empty `settings.json`. The product log is the one named exception. `packages/db` announces a call on the turned-off database through a diagnostics channel, so the guard sees calls that only log their error. DuckDB opened by product code is not blocked at run time; the shard check rejects its driver in unit files. `mock.module` is rejected by the shard check, and the time report is part of the unit job summary.

## 3.5 Add the smoke suite

**Goal.** In at most four minutes, CI shows that the compiled app starts and that its main journeys work.

**Prerequisites.** 3.2 for the folder and 2.2 for the gate.

**Scenarios**

|#|Scenario|Reuse from|
|---|---|---|
|1|A fresh install starts and shows the Setup Wizard|`fresh-install/fresh-install.spec.ts`, "user steps through wizard and lands on home page"|
|2|An existing database upgrades and opens|`tests/upgrade/source-release.spec.ts` or `ci:check-db-upgrade`, whichever is faster|
|3|UDP packets from one game appear on the live dashboard|One test from `seeded/live/channels.spec.ts`|
|4|A completed lap is saved and listed|Continue from scenario 3|
|5|A saved lap opens in Analyse|`seeded/analyse/core-flow.spec.ts`|
|6|Two laps open in Compare|`seeded/compare/base-flow.spec.ts`|
|7|A session exports and imports again|`packages/sessions-page/test/e2e`, import spec|
|8|Settings persist after a restart|`packages/settings/test/e2e`, persistence spec|
|9|Every registered game's home route loads|`seeded/routes/health.spec.ts`|

**Files and symbols**

|File|Change|
|---|---|
|`apps/e2e/tests/smoke/*.spec.ts` **(new folder)**|The nine scenarios|
|`apps/e2e/config/projects.ts`|Project `smoke` **(new)**|
|`apps/e2e/package.json`, `package.json`|`test:smoke` **(new)**|
|`packages/tooling/run-browser-verification.ts`|New kind `smoke`|
|`.github/workflows/build-test.yml`|Job `smoke` **(new)** after `build`; E2E and visual jobs also wait for it|
|`packages/tooling/ci/ci-result.ts`, `affected-verification.ts`|Expected on every non-draft pull request that changes code, and on `main`|

**Tasks**

1. Write the scenarios. Move a test when smoke covers it completely; otherwise keep the detailed one and write a short journey.
2. Let smoke create its own data by importing one small recording with at least two laps. It does not wait for the seeded database, which takes about four minutes on a cache miss.
3. Run scenarios 1 and 2 on their own servers. Run 3 to 9 in order on one server.
4. Add the job, first without letting E2E wait for it. Let E2E wait once it has passed 30 runs in a row.
5. Prove that it can fail: prevent the server from starting, then break one route.

**Requirements**

- Compiled build only, never the development server.
- At most 12 scenarios, 60 s each and 4 minutes in total. A new scenario must replace another one once the limit is reached.
- No screenshots, no fault injection, no external services.

**Edge cases**

|Case|Handling|
|---|---|
|One early scenario fails|Later ones that need its data are reported as not run; the job fails|
|Smoke is flaky|Remove E2E's dependency on it at once, fix it as in step 1.4, then restore it|
|A pull request changes only documentation|Smoke is not expected (E2)|
|A new game is added|Scenario 9 reads the game registry, so it is included automatically|

**Commands**

```bash
bun run build:browser
bun run test:smoke
```

**Acceptance criteria**

- `3.5-a`: AC9.
- `3.5-b`: smoke fails when the server cannot start and when one main route returns an error.
- `3.5-c`: AC6 over 20 runs.

**Validation.** S6.

**Rollback.** Remove the job from the `needs` lists, then the job.

**Move on when** `3.5-a` and `3.5-b` hold.

**Result.** Nine scenarios in three files run against the compiled app in 24 s on Windows after the build, with no seeded database, recording or external service. `upgrade.spec.ts` opens a database built by the migrations up to version 66. `journey.spec.ts` sends three synthetic F1 laps over UDP instead of importing a recording, so scenarios 4 to 8 use data that went through the real capture path. The server helper of the race strategy specs moved to `packages/e2e-support` as `IsolatedServer`; both suites use it. The project has no retries, 60 s per test and four minutes in total. Smoke fails when the binary exits at start, when a game home page does not exist and when a request on it returns 500. The `smoke` job is expected whenever CI builds the app. E2E and visual jobs do not wait for it yet: that needs 30 runs in a row on CI, as does `3.5-c`. The detailed wizard and route tests stay in their own projects.

---

# Step 4: shared client packages

These steps move product code. Behavior stays the same, and existing tests prove it. Visual comparison must show no differences.

## 4.1 Extract `client-ui`

**Goal.** Features can import shared controls directly instead of receiving them from the app.

**Prerequisites.** 3.2, so the new package starts with the right test folders.

**What moves**

- 31 files, about 1,950 lines, from `apps/client/src/components/ui`.
- `components/shadcn-studio/combobox/combobox-02.tsx`, because a control in `components/ui` imports it.
- `components/shadcn-studio/toggle-group/toggle-group-03`, because three feature hosts inject it.

The controls depend only on `@raceiq/frontend-pure/class-names` and outside libraries, so nothing else has to move first. 105 files in `apps/client` import them.

**Files and symbols**

|File|Change|
|---|---|
|`packages/client-ui` **(new)**|`package.json`, `tsconfig.json`, `turbo.json` with tag `client`, `tailwind.css`, `src/`, `test/unit`|
|`packages/client-ui/package.json`|One export per control, such as `./button`; no wildcard or root export|
|`apps/client/src/index.css`|Import `@raceiq/client-ui/tailwind.css`|
|`apps/client/components.json`|Aliases `ui` and `components` point to the new package|
|105 importing files, stories and tests in `apps/client`|New import path|
|`turbo.json`, `boundaries.tags`|Rule for tag `client`: may not depend on `feature`, `app`, `client-app`, `backend` or `tooling`. `scene-3d` has this tag too, so check that it still passes|
|`apps/e2e/turbo.json`, `browser:ui-shared:impact`|Replace the `components/ui` paths with the new package|
|`AGENTS.md`, `docs/architecture/feature-packages.md`|New location of shared controls|

**Tasks**

1. Record a visual baseline of Storybook and the responsive pages.
2. Create the package and move the files with `git mv`.
3. Change every import. Leave no forwarding files.
4. Add the Tailwind source line, so class names in the package still generate CSS.
5. Compare the generated CSS before and after.
6. Move the unit tests of the controls with them.
7. Check that adding a control with the shadcn CLI writes into the new package.

**Requirements**

- No control gains a dependency on stores, translations, routing or requests. A control that needs text receives it as a prop.
- React, Base UI and Tailwind versions match `apps/client`.

**Edge cases**

|Case|Handling|
|---|---|
|Classes are missing in the production build only|Task 5 catches it; add the package to the Tailwind sources|
|Two copies of React|Declare React as a peer dependency and check the lockfile|
|A control contains hard-coded text|Leave behavior unchanged here; note it for translation separately|
|The package order in CSS changes which style wins|Import `client-ui` before the feature packages|
|Open pull requests edit the old files|Merge at a quiet time; Git follows the renames|

**Commands**

```bash
bun run typecheck
bun run lint
bun run build
bun run ui:diff
```

**Acceptance criteria**

- `4.1-a`: `apps/client/src/components/ui` no longer exists.
- `4.1-b`: visual comparison reports no difference.
- `4.1-c`: `bunx turbo boundaries` rejects an import from `client-ui` to a feature.

**Validation.** Part of S18 (shared control) and S20 (boundary).

**Rollback.** Revert the pull request. It contains no behavior change.

**Move on when** all three criteria hold.

**Result.** The 33 controls live in `packages/client-ui` with one export each. Six of them already read translations, which the plan had missed. They now take their text from a `ControlLabelsProvider`; the app fills it in `apps/client/src/features/control-labels-host.tsx`, next to the feature hosts. A control without the provider throws, so a missing one cannot show English by accident. The production CSS is byte for byte the same as before. The tag is named `client-lib`, because Turborepo treats a tag called `client` as the rules of the package `client`; `apps/client` keeps only `client-app`, and every rule that denied `client` now denies both. An import of `@raceiq/setups` in a control makes `bun run lint` fail. `shadcn add progress --dry-run` writes to `packages/client-ui/src`. No control had a unit test of its own, so the package has no `test` folder yet. `Combobox02` has two hard-coded English labels, "Show options" and "Hide options", left as they were.

## 4.2 Break the contract cycles

**Goal.** Shared stores and hooks can move into a package without depending on features that will depend on them.

**Why.** Some of the 38 shared files import from feature packages. Those features will import `client-platform`, which would create a cycle.

**Prerequisites.** 3.2.

**Files and symbols**

|Shared file in `apps/client/src`|Imports|Solution|
|---|---|---|
|`hooks/settings.ts`, `stores/telemetry.ts`|Types `DisplaySettings`, `VersionInfo` from `@raceiq/settings/contracts`|Move the types to `packages/shared`|
|`hooks/catalog-queries.ts`|Type `TrackInfo` from `@raceiq/tracks-catalogue/contracts`|Move the type to `packages/shared`|
|`lib/canvas/draw-track.ts`|Types `DrawTrackOptions`, `Point` from `@raceiq/tracks-catalogue/contracts`|Move the types next to `draw-track.ts`, which owns the function|
|`lib/game-routes.ts`|Type `TuneReviewTrackTab` from `@raceiq/session-analyse/contracts`|Move the type to `packages/shared`|
|`hooks/dashboard-cars.ts`|Function `teams` from `@raceiq/cars-catalogue/ui`|Move `teams` to `packages/frontend-pure` if it is pure; otherwise leave this hook with the cars feature|
|`hooks/track-queries.ts`|Function `isReplaySceneryEnabled` from `@raceiq/lap-replay/ui`|Move the function to `packages/lap-replay-contracts` if it is pure; otherwise pass the value in|

Imports from `lap-replay-contracts`, `live-engineer-core` and `race-strategy-core` create no cycle, because those packages do not depend on the client. Two tags would still block them under the new `client` rule from step 4.1:

- `packages/lap-replay-contracts` has the tag `feature`. Change it to `contracts` and check that it meets those rules.
- `packages/race-strategy-core` has the tag `backend`, and `stores/telemetry.ts` uses its type `RaceStrategySnapshot`. Move that contract to `packages/shared`.

`hooks/useWebSocket.ts` and `lib/websocket-messages.ts` import from `live-engineer`, `race-strategy`, `settings` and `overlays`. They connect the live stream to several features, so they are app wiring and stay in `apps/client`.

**Tasks**

1. For each row, find every user of the symbol with the language server.
2. Move the symbol and update all users. The old module does not re-export it.
3. If a type has a Zod schema, move both together.
4. Run the boundary check after each row.

**Requirements**

- `packages/shared` stays free of React and browser APIs.
- One commit per row.

**Edge cases**

|Case|Handling|
|---|---|
|A type depends on other feature types|Move the smallest complete set; if that grows beyond a few types, define a narrow type in the shared package instead|
|Server code uses the same contract|It imports from the new place too|
|More changes to `packages/shared` select more features|Accepted; step 6.4 measures it|

**Commands**

```bash
bun run typecheck
bunx turbo boundaries
bun run test:unit
```

**Acceptance criteria**

- `4.2-a`: none of the 38 shared files imports from a feature package.
- `4.2-b`: no compatibility re-export remains.

**Validation.** Typecheck and unit tests of every package that used a moved symbol.

**Rollback.** Per commit.

**Move on when** both criteria hold.

**Result.** All rows are done, one commit each for the large ones. Types moved to `packages/shared`: the settings, version and replay panel layout types (`platform/runtime`), the track map and drawing types (`racing/tracks/track-info`), the tune review tab (`racing/tuning/review-tab`). `RaceStrategySnapshot` needed five schema files, now in `racing/strategy`. `drawTrack`'s option types went to `packages/shared` instead of next to the function, because the tracks feature uses them too and may not import the app; that also removed a second copy of `PitLine`. `teams` became `f1Teams` in `packages/frontend-pure`. `isReplaySceneryEnabled` reads `localStorage`, so it went to `packages/frontend-pure` and not to the contracts package.

`packages/lap-replay-contracts` got the tag `algorithm`, not `contracts`: it contains decoders and uses a type from `packages/analysis-core`, which the `contracts` rule denies. `lib/game-routes.ts` also read the feature flags from `packages/runtime-config`, which has the tag `backend`; the flag store moved to `packages/shared`.

Only `hooks/useWebSocket.ts` and `lib/websocket-messages.ts` still import features, as planned.

## 4.3 Extract `client-platform`

**Goal.** Features import stores, hooks, request transport, sign-in, units and translations directly.

**Prerequisites.** 4.1 and 4.2.

**What moves**

|Export of `packages/client-platform` **(new)**|Files from `apps/client/src`|
|---|---|
|`./rpc`|`lib/rpc.ts` without `AppType`, `rpc-json.ts`, `rpc-error.ts`, `dashboard-auth.ts`, `report-error.ts`, `error-source.ts`|
|`./query`|`lib/queryClient.ts`, `hooks/query-keys.ts`|
|`./stores`|`stores/game.ts`, `telemetry.ts`, `ui.ts`, `dev-events.ts`, `dev-telemetry.ts`|
|`./hooks`|`hooks/aligned-telemetry.ts`, `catalog-queries.ts`, `dashboard-cars.ts`, `dashboard.ts`, `laps.ts`, `opponents.ts`, `session-queries.ts`, `settings.ts`, `track-queries.ts`, `tunes.ts`, `useLocalStorage.ts`, `useUnits.ts`|
|`./format`|`lib/format.ts`, `locale.ts`, `lap-sectors.ts`, `track-display-name.ts`|
|`./routes`|`lib/game-routes.ts`, `track-routes.ts`|
|`./canvas`|`lib/canvas/draw-track.ts`, `lib/rendering/canvas-size.ts`|
|`./settings`|`lib/settings-storage.ts`, `is-ai-configured.ts`, `chatgpt-recovery.ts`|
|`./media`|`lib/sound.ts`, `lap-export.ts`|
|`./messages`, `./runtime`|Compiled translations|

A hook that only one feature uses goes to that feature in step 5, not here.

**Request types.** `lib/rpc.ts` types its client with `AppType` from `@raceiq/backend/routes/index`. A package may not import from an app, and that type would tie every feature to the whole backend. Instead:

```ts
export function createRpcClient<Routes extends Hono<any, any, any>>() {
  return hc<Routes>("/", { fetch: authenticatedFetch });
}
```

Each feature calls it with the type of its own routes. `apps/client` keeps one client typed with `AppType` for areas that are still in the app.

**Files and symbols**

|File|Change|
|---|---|
|`packages/client-platform` **(new)**|Package files as in 4.1, tag `client`|
|`apps/client/src/lib/rpc.ts`|Becomes `createRpcClient<AppType>()` only|
|`packages/tooling/dev/paraglide-build.ts`, `paraglide-dev.ts`, `packages/tooling/i18n/check-message-keys.ts`|New translation location|
|`turbo.json`, tasks `i18n:compile`, `client#build`, `client#typecheck`|New owner and dependencies|
|`.github/workflows/build-test.yml`, artifact `raceiq-paraglide`; `playwright.yml`|New paths|
|`apps/client/vite.config.ts`, `packages/tooling-ui/src/ui/build-storybook.ts`, `packages/runtime-config/settings.ts`, `packages/overlays/test/e2e/overlay-widgets.spec.ts`, `packages/tooling/turbo.json`, `apps/e2e/turbo.json`|Paths to translations|
|`packages/live-engineer/contracts/ui-messages.ts`, `packages/settings/contracts/messages.ts`|Paths to translations|
|`AGENTS.md`, `apps/client/README.md`, `apps/client/messages/README.md`, `packages/shared/platform/i18n/README.md`, `docs/contributing/e2e-testing.md`|New locations and the new way to create an API client|

**Tasks**

1. Move translations first, in their own pull request. Check all supported locales, the development server, Storybook and the production build.
2. Move transport and query code. Keep one CSRF token and one session counter in the running app: the module must be loaded once.
3. Move the stores. They must also exist only once.
4. Move the hooks, formatters and other helpers, one export at a time.
5. Update imports in `apps/client`. Leave no forwarding files.
6. Replace the `apps/client/src/lib`, `hooks` and `stores` paths in `apps/e2e/turbo.json` with the package.

**Requirements**

- No export re-exports a feature.
- `X-Game-Id` handling, credentials, CSRF and the `raceiq-auth-required` event work exactly as before.
- Test files that replaced `@/…` modules with mocks are updated to the new path. A mock that no longer matches would silently stop working.

**Edge cases**

|Case|Handling|
|---|---|
|A store exists twice, once from the package and once from an old path|Remove the old file in the same commit; a test checks that app and feature see the same store|
|Hot reload resets the CSRF token during development|Compare with today's behavior; fix it only if it is worse|
|A translation change selects every feature|Accepted at first. Measure how often it happens over 40 `main` commits. If it causes more than a tenth of full selections, move feature messages into the features (E22)|
|Message types make type checking slow|Compare typecheck time before and after; keep the generated declarations as one shared file|
|A hook needs a feature after all|It belongs to that feature or to app wiring; do not add the dependency (E25)|

**Commands**

```bash
bun run i18n:check-keys
bun run i18n:validate
bun run typecheck
bun run build
bun run test:e2e --affected
```

**Acceptance criteria**

- `4.3-a`: the moved files no longer exist in `apps/client`, except the small `rpc.ts`.
- `4.3-b`: signing in, an expired session and a CSRF-protected change work in E2E.
- `4.3-c`: every locale builds, and the key check passes.
- `4.3-d`: visual comparison reports no difference.
- `4.3-e`: `client-platform` depends on no feature and no app.

**Validation.** S18 (shared store or hook), S20 (translation, boundary, cycle). All E2E features run on these pull requests.

**Rollback.** One pull request per task, reverted in reverse order.

**Move on when** all five criteria hold.

**Result.** Built in two pull requests: translations, then shared code. Messages, the inlang project and the compile task now live in `packages/client-platform`, and every consumer imports `@raceiq/client-platform/messages` and `/runtime`. All locales pass the key check and validation, the production CSS is byte-identical, and the smoke journey passes 9 of 9. The Storybook build key covered only files under `apps/`, so a package change could reuse an old Storybook build; it now covers the whole repository.

The shared code differs from the table above in these ways:

- Each module has its own export (`./stores/game`, `./hooks/laps`) instead of one per folder, so importing one hook does not load all of them. `useFeatureFlag` moved here from `runtime-config`.
- Shared hooks need a few backend routes. Importing `AppType` would break `4.3-e`, so `rpc/platform-routes.ts` lists only those routes, and a type test in `apps/client` fails and names the route when the list and the backend differ.
- `dev-events.ts` stays in the app: only the app uses it, and its message type leads to `packages/db`. `turbo boundaries` found this.
- Tests that cover only moved code moved with it. `shared-client-platform.test.ts` checks that the app and every package load one copy of the stores and the request session.

---

# Step 5: let Turborepo select features

## 5.1 Convert `session-analyse` (the pilot)

**Goal.** Turborepo alone decides correctly when `session-analyse` tests run.

**Why this feature.** It has one spec file (74 s) and a medium-sized host with 22 injected app modules.

**Prerequisites.** 4.3 and 2.5.

**What the host injects today, and where each part goes**

|Injected|New source|
|---|---|
|`m`, `Button`, `Badge`, `Dialog*`, `SearchSelect`|`client-ui`, `client-platform`|
|`useGameId`, `getGameRoute`, `useSessions`, `useSessionLaps`, `useAlignedTelemetry`, `useUnits`, `useTrackOutline`, `useTrackCorners`, name lookups, `formatLapTime`|`client-platform`|
|`usePersonalRacingLine`, `useLapRacingLines`|Their hook file is shared with `lap-replay`, so it goes to `client-platform`|
|`fetchReviewLaps`, `fetchSessionLineSpread`|The feature's own API client|
|`LapTimeChart`, `TireGrid`|Live dashboards use both, and `overlays` uses `LapTimeChart`. Move them to `client-ui` if they only take props; otherwise pass them in until Live has a package|
|`IRacingIncidentReport`|Move into this feature; nothing else uses it|
|`SectorDetailView`, `SectorMap`, `TrackFocusView`, `CoachingTrackMap`, `CoachingTraceChart`, `IssuePill`, `CornerBars` and metric helpers|Move from `packages/setups/ui/tunes` into this feature. `setups` already imports `ExperimentReviewDashboard` from `session-analyse`, so it can import these too; the other direction would be a cycle|
|`LapAnalyse`|The complete Analyse page. The app route passes it in as a prop|

`LapAnalyse` stays the one injected component. It is composition of two pages, not a hidden shared control. A change to it selects the Analyse feature, and a journey in `apps/e2e` covers it inside this page.

**Files and symbols**

|File|Change|
|---|---|
|`packages/session-analyse/ui/**`|Replace `useSessionAnalyseHost()` with imports|
|`packages/session-analyse/ui/host.tsx`, `contracts/ui.ts` (`SessionAnalyseHost`), `contracts/messages.ts`|Deleted, except types that are real contracts|
|`packages/session-analyse/ui/rpc.ts` **(new)**|`createRpcClient<SessionAnalyseRoutes>()`|
|`packages/session-analyse/server/index.ts`|Export type `SessionAnalyseRoutes` **(new)**, the return type of `createSessionAnalyseRoutes`|
|`apps/client/src/features/session-analyse-host.tsx`, `feature-hosts.tsx`|Deleted, and its entry removed|
|`packages/session-analyse/package.json`|Declare every package it imports|
|`packages/session-analyse/turbo.json`|Remove `e2e:impact`; `test:e2e` uses the package graph|
|`packages/session-analyse/package.json`, script `test:e2e`|Build first when run locally; in CI use the downloaded build|
|`packages/tooling/ci/affected-verification.ts`, `projectTasks`|This feature is selected with `turbo query affected --tasks test:e2e`; the others keep `e2e:impact`|
|`packages/tooling/test/check-feature-boundaries.ts`, `checkFeatureBoundaries`|Allow `import type` from `../server` in `ui/rpc.ts` only|
|`apps/e2e/tests/journeys/session-analyse-lap.spec.ts` **(new)**|Opens a session review and then a lap in Analyse|

**Tasks**

1. Record the current behavior: test count, visual baseline, and which of 40 past `main` commits select this feature.
2. Prove the request types. Import the route type into `ui/rpc.ts` and run the UI type check. It must not pull in Bun or database types as errors, and must not slow the check noticeably. If it does, define the response types in `contracts/` and have both the server and the UI use them.
3. Replace the injected parts, one row of the table at a time.
4. Delete the host files.
5. Remove the hand-written selection inputs for this feature.
6. Make the app build a prerequisite in CI, not a Turborepo dependency of `test:e2e`. Turborepo treats a task as affected when a task it depends on is, so a build dependency would select the feature on every change.
7. Declare all backend packages whose routes the page calls. A page that calls another feature's route depends on that feature's contract.
8. Replay the 40 commits with the new selection and compare.

**Requirements**

- No visible change, and no change to requests or routes.
- One API client file per feature, following the project rule that API calls use Hono RPC.
- A dependency that only tests need goes into `devDependencies`. It still selects the tests.

**Edge cases**

|Case|Handling|
|---|---|
|The parts moved out of `setups` need other code from `setups`|Move that code too if it is about reviewing sessions; otherwise pass it in as a prop. Never import `setups` from here (E25)|
|A page calls a route that still lives in `apps/backend`|Selection cannot see it. Move the route into a package, or keep that input written by hand and list it in the pilot report|
|Only app wiring changes|Smoke and journeys run; the feature does not (E20)|
|The backend mounts the route with a different `resolveLapCorners`|That is app wiring; the journey covers it|
|The feature is half converted when a release is due|Merge only the finished conversion; the host file stays until then (E26)|
|`fallow` reports the shared types as unused|Trace the symbol first; add an exception only with a reason|

**Commands**

```bash
bun run --cwd packages/session-analyse typecheck
bun run --cwd packages/session-analyse test:boundaries
bunx turbo query affected --tasks test:e2e
bun run test:e2e --affected
bun run test:affected-replay --commits 40
```

**Acceptance criteria**

- `5.1-a`: AC17 and AC20 for this feature, with `LapAnalyse` as the only documented composition.
- `5.1-b`: AC14 for this feature.
- `5.1-c`: over 40 `main` commits, the new selection skips no commit where one of the feature's tests fails.
- `5.1-d`: test count and visual comparison are unchanged.

**Validation.** S12 with this feature, S18, S19, S20, S22 for this feature.

**Rollback.** Revert the pull request. The old inputs return with it.

**Move on when** the pilot report for step 5.2 is complete.

**Result.** `session-analyse` imports its controls, hooks and review views directly. `useSessionAnalyseHost`, its host files and the `e2e:impact` task are gone, and `LapAnalyse` is the only injected component. The production CSS is byte-identical, and the smoke journey passes 10 of 10. Differences from the plan:

- `TireGrid` was injected but never used, so the injection was dropped. `LapTimeChart` and `SetupRangeBar` only take props and moved to `client-ui`.
- `ui/rpc.ts` types the feature's requests from its own server routes. The boundary check allows type-only imports of `../server` and `hono` there and nowhere else.
- The journey is a step in the existing smoke journey instead of a new `journeys/` project. It opens a lap inside its session and returns to the review, on the server that already runs.
- `test:e2e` still depends on `browser:seed:impact`. This covers the test harness, the seeded database and the backend that serves every feature.

## 5.2 Decide whether to continue

**Goal.** Continue only if the pilot shows that the approach works.

**Prerequisites.** 5.1.

**The report contains**

|Question|Measure|Continue if|
|---|---|---|
|Is it safe?|Commits where a failing test was skipped|None|
|Is it more accurate?|Selected commits before and after, out of 40|At least one fewer; no commit selected that should not be|
|Is it simpler?|Hand-written inputs removed and left over|None left, or each has a named follow-up|
|What does it cost?|Changed lines, review time, new exceptions|Written down|
|Did it break anything?|Regressions found after merging|None within one week|

**Tasks**

1. Replay the last 40 `main` commits with the old and the new selection. For each commit, record whether the feature was selected and why.
2. Apply ten deliberate faults, because 40 commits may contain few or no failing tests for one feature: two in its UI, two in its routes, one in a shared control it uses, one in a shared hook, one in a package its server uses, and three in unrelated features. Record the expected and the actual selection.
3. List every hand-written input and every injected component that is left, with the reason.
4. Wait one week after merging and list regressions in this feature on `main`.
5. Fill in the table above and present it to the user with one recommended outcome.

**Requirements**

- No other feature is converted before the user decides.
- The report states how many real failing tests the replay contained. A replay without failures does not prove safety; then only the deliberate faults count as evidence.
- Skipped or failed parts of the replay are reported as such, not left out.

**Files.** The report goes into the plan's Validation section.

**Outcomes**

|Result|Next|
|---|---|
|All conditions hold|Step 5.3|
|Safe but not more accurate|Stop converting. Keep steps 1 to 3 and the shared packages, and keep hand-written inputs for the rest|
|Not safe|Restore the old inputs, find the hidden dependency, and repeat the pilot once|

**Edge cases**

|Case|Handling|
|---|---|
|It is safe only because the feature depends on almost everything|Do step 6.4 before 5.3|
|An old commit cannot be installed or built|Replace it with the next older one and say so|
|A regression is unrelated to the conversion|List it with its cause; it does not count against the pilot|

**Commands**

```bash
bun run test:affected-replay --commits 40
bun run test:affected-canary --commits 20
```

**Acceptance criteria.** `5.2-a`: the report exists, and the user has chosen an outcome.

**Validation.** S22 for the pilot.

**Rollback.** Not applicable; no code changes.

**Decision.** The user chose to convert the other features, although the pilot was safe but not more accurate.

**Move on when** the user approves the outcome.

## 5.3 Convert the other features

**Goal.** Turborepo selects every feature.

**Prerequisites.** 5.2 approved.

**Order and known work.** One pull request per feature, small hosts first.

|Order|Feature|Injected app modules|Known special work|
|---|---|---|---|
|1|`live-engineer`|8, plus 12 in the development host|Development host uses `AnalyseDataPanel`, `AnalyseTrackMap`, `AccOpponentStandings`, `F1CarDamageSection`|
|2|`cars-catalogue`|15|7 are shared controls; `forza/PiBadge` needs a home. The host uses relative imports, so a search for `@/` misses them|
|3|`race-strategy`|18|7 are shared controls and no other components; the rest is hooks, stores and transport|
|4|`assistant-ui`|18|10 are shared controls; the rest is transport, settings and stores|
|5|`lap-replay`|23|`LoadingIndicator`, `SteeringWheel`, `AnalyseDataPanel`, `CompareAiPanel`, `TireDiagram`, `resolve-car-model`, `data/car-models`|
|6|`overlays`|25|`RaceInfo`, `WeatherWidget`, `LiveTrackMap`, `CarDamageDiagram`, `WheelCard`; it also imports `stories/fakeData`, which must move out of stories|
|7|`tracks-catalogue`|33|`AccTrackSetups`, `F125Leaderboard`, `TrackGuide`, `TrackSetups`, `DashboardInsights`|
|8|`sessions-page`|34|Import dialogs, `RaceResultLedger`, `SessionCleanupDialog` (also used by `settings`)|
|9|`settings`|37|`ReleaseNotes`, `AccessSection`, `RecordingLayoutMigration`, `ClassificationMigration`, `SessionDownsampleDialog`|
|10|`setups`|39|`AnalyseTrackPanel`, `F1SetupModal`, `SetupRangeBar`, experiment hooks|

`game-lmu` is a game package, not a page. Its browser specs test how other features show LMU data. Its `test:e2e` task belongs in its test package, which declares the features that it opens.

**Where a component goes**

1. Only one feature uses it: into that feature.
2. Several features use it and it takes only props: into `client-ui`.
3. Several features use it and it loads data: into the feature whose subject it is; the others import it.
4. It connects pages: it stays in the app and is passed as a prop, listed in `docs/architecture/feature-packages.md`.

**Files and symbols.** For feature `<name>`, the same set as in step 5.1: `packages/<name>/ui`, `ui/rpc.ts`, `server/index.ts`, `package.json`, `turbo.json`, `apps/client/src/features/<name>-host.tsx`, its entry in `feature-hosts.tsx`, its line in `projectTasks`, and the paths it needs in `apps/e2e/turbo.json`.

**Tasks for each feature**

1. List the injected symbols and give each one a destination with the rules above.
2. Do tasks 1 to 8 of step 5.1.
3. Apply five deliberate faults and check selection: its UI, its route, a shared control it uses, a shared control it does not use, and another feature.
4. Update the list of exceptions.

**Areas that are still in `apps/client`.** Analyse, Compare, Live, Home, Experiments, Routes, Tunes and fresh install have no package. Their E2E depends on the `client` package, so any change in `apps/client` selects them all. After the ten conversions, measure how often that happens. Extract Compare (about 2,800 lines used only there) and Live (about 2,500) if it happens often. That would be new scope and needs approval.

**Requirements**

- Features may import each other's `ui` or `contracts`, but not in a circle.
- Existing imports between features stay: `assistant-ui` to `lap-replay`; `overlays`, `session-analyse` and `settings` to `race-strategy`; `setups` to `session-analyse` and `tracks-catalogue`; `lap-replay` to `tracks-catalogue`.

**Edge cases**

|Case|Handling|
|---|---|
|Two features need the same component at the same time|The first conversion moves it to its final place, and the second one only changes its import|
|A component uses `AnalyseTrackPanel` or another large part of Analyse|Pass it in as composition until Analyse is extracted|
|Two conversions are open at once|They conflict in `feature-hosts.tsx` and `projectTasks`; merge one, then update the other|
|A moved component has a story|Move the story and check that Storybook finds it|

**Commands.** As in step 5.1, with `packages/<name>`.

**Acceptance criteria**

- `5.3-a`: AC14, AC17 and AC20 for each feature.
- `5.3-b`: `apps/client/src/features` holds no host that injects controls, stores or transport.
- `5.3-c`: a replay over 40 `main` commits skips no failing test.

**Validation.** S12, S18, S20, S22 for each feature.

**Rollback.** Per feature.

**Result.** All ten features are converted, in one pull request instead of ten. The user asked for the shortest path, and the conversions change the same shared files.

- `apps/client/src/features` keeps two files: the translated labels of the shared controls, and the panels of Analyse and Compare that lap replay shows. No control, store or transport is injected (`5.3-b`).
- The package graph selects the specs of every feature. `@raceiq/game-lmu` keeps its input list, because it has no page and its specs open the pages of other features.
- Each `test:e2e` task also names the app pages that its specs open. The car pages (`apps/client/src/components/logbook`) are still in the app, so the car task names the packages that they use. The selection test found that gap.
- Components that moved from the app to a feature stay visible to the app-side suites: `browser:ui-shared:impact` and the area tasks list those `ui/` folders.
- Composition stays a prop: `SetupImport` on `SessionsPage`, and the Analyse and Compare panels listed in `docs/architecture/feature-packages.md`.
- New dependencies: `settings` on `sessions-page` and `live-engineer`; `setups` and `race-strategy` on `assistant-ui`; `overlays` on `setups`. `settings` no longer depends on `race-strategy`. Turborepo reports no circle.

**Move on when** all ten are converted, or the remaining ones are listed with a reason and keep their old inputs.

## 5.4 Delete the old selection code

**Goal.** There is one way to select tests.

**Prerequisites.** 5.3 complete for every feature, and 6.1.

**Files and symbols**

|Remove|Replacement|
|---|---|
|`e2e:impact` in the nine feature packages|`test:e2e` in the package graph|
|`browser:*:impact` tasks in `apps/e2e/turbo.json` and root `turbo.json`|Same|
|`packages/tooling/ci/e2e-project-inventory.ts`|Workspaces with a `test/e2e` folder, found automatically|
|`packages/tooling/test/import-graph.ts`, `planTestSelection`, `buildImportGraph` (1,266 lines)|None for selection|
|`RACEIQ_TEST_SELECTION` and `RACEIQ_TEST_SELECTION_DIGEST` in `run-turbo.ts`, `run-suite.ts`, `affected-canary.ts` and `turbo.json`|None|
|The selection parts of `affected-verification.ts` (`projectTasks`, `mapped`, `changedTaskDefinitions`, `revisionInventory`, `baseInventory`)|`turbo query affected`, then `planRunners`|

**Keep:** `planRunners`, `ci-result.ts`, the seed key script, receipts, the lockfile check (`lockfileCoveredByManifests`) unless `turbo query affected` handles lockfile changes as precisely, and the visual, desktop and utility decisions that have no feature owner.

**Tasks**

1. `packages/test-support/src/data/fixture-needs.ts` also uses the import graph. Move the part it needs into `test-support` first, or find fixtures another way.
2. Run old and new selection side by side on pull requests for two weeks and report differences. The old one still decides.
3. Let the new one decide, with the old one reporting.
4. After another week without a wrongly skipped test, delete the old code and its tests.
5. Playwright projects come from the workspaces found, so a new feature needs no registration.
6. Write one ADR that replaces the outdated parts of ADR 0015 and 0016, and update `docs/architecture/feature-packages.md`, `docs/contributing/e2e-testing.md`, `apps/e2e/README.md` and `AGENTS.md`.

**Requirements**

- When comparison is impossible, for example because history is missing, everything is selected. This is today's behavior.
- Changes to the lockfile, root config, workflows or shared E2E setup select everything, as today.

**Edge cases**

|Case|Handling|
|---|---|
|A deleted package or file|Compare with the merge base, as today, so that its dependents are selected|
|A workspace has specs but no `test:e2e` script|The tier check fails (E15)|
|A shallow checkout|Select everything|
|Local uncommitted changes|`bun run test:e2e --affected` includes them, as today|

**Commands**

```bash
bunx turbo query affected --tasks test:e2e
bun run test:affected-replay --commits 40
bun run test:tooling
```

**Acceptance criteria**

- `5.4-a`: AC12, AC17 and AC18.
- `5.4-b`: `rg "e2e:impact|browser:.*:impact|import-graph|e2e-project-inventory"` finds nothing outside historical documents.
- `5.4-c`: the number of removed and remaining lines of selection code is recorded.

**Validation.** S8, S21, S22.

**Rollback.** Until task 4, switch back to the old decision. Afterwards, revert the deletion.

**Result so far.** Task 1 is done: the part of the import graph that finds fixtures lives in `test-support` and does not depend on the selection code. Tasks 2 to 4 wait for the calendar: two weeks of side-by-side reports, then one more week before the old code goes.

**Move on when** all three criteria hold.

---

# Step 6: backend pieces

## 6.1 Move tests that do not need the backend app

**Goal.** Changing the backend app no longer reruns tests of other packages.

**Why.** 172 of 319 backend unit and integration files never import `apps/backend/src`, directly or through helpers.

**Prerequisites.** 3.2.

**Destinations.** Including tooling and recording files, 191 test files under `apps/backend/test` have no path to `apps/backend/src`. Their most-imported package is:

|Destination|Files|
|---|---|
|`backend-core`|31|
|`assistant`|29|
|`shared`|28|
|`db`|22|
|`capture-formats`, `experiments`|9 each|
|`analysis-core`|8|
|`game-sdk`|7|
|`game-ac-evo`, `live-engineer-core`|4 each|
|`telemetry-core`, `runtime-config`|3 each|
|Other packages|A few each|
|No clear package|23; decide by reading them|

The count of imports only suggests an owner. The right one is the package whose behavior the test checks.

**Files and symbols.** The test files, their helpers in `apps/backend/test/support`, `package.json` of each destination (`raceiq.testPreloads`, `devDependencies`), and the ledger.

**Tasks**

1. Set `target_owner` in the ledger for all 191 files.
2. Move the shared helpers they need to `packages/test-support`, or next to their only user.
3. Move one destination at a time, starting with `db`, which has clear ownership.
4. Add the preload `@raceiq/backend-core/runtime/test-preload` to destinations whose tests need a database. If that would make a package depend on something above it, use the nested test package pattern of `game-lmu` instead.
5. Run each moved file alone and with its new suite.

**Requirements**

- A package's tests may not import `apps/*`.
- Move test files unchanged except for paths.

**Edge cases**

|Case|Handling|
|---|---|
|A test needs all game adapters|Use `@raceiq/game-catalogs/games/init` where metadata is enough. If it needs the server adapters from `apps/backend/src/games/init.ts`, see step 6.2|
|A move creates a dependency cycle through test dependencies|Use a nested test package|
|The test reads repository files by relative path|Resolve them from the repository root helper in `test-support`|
|The destination has no `test:integration` script|Add it; the folder rule selects the files|

**Commands**

```bash
bun packages/tooling/test/run-suite.ts all --package @raceiq/<name>
bun run test:shards
bunx turbo boundaries
```

**Acceptance criteria**

- `6.1-a`: AC11 for each destination.
- `6.1-b`: every test file left in `apps/backend/test` reaches `apps/backend/src`, or has a reason in the ledger.
- `6.1-c`: a change only in `apps/backend/src` reruns no moved test.

**Validation.** S10, S19.

**Rollback.** Per destination.

**Result.** 176 test files moved from `apps/backend/test` to the packages they test, which leaves 207 of 383 there. A change only in `apps/backend` now selects the suites of the backend, the client, the browser harness, `game-lmu-tests` and `frontend-contract-tests`, and of no package that received tests. Differences from the plan:

- Tests below `test-support` in the package graph cannot use it, so five helpers moved next to their owner instead: the migration runner and the native database loader to `packages/db/test-support`, the dashboard reducer to `packages/shared/test-support`, and two AI provider helpers to `packages/assistant/test/support`.
- 14 files that do not import the backend stay, each with a reason in the ledger. Most start the backend as a process; `acc-fuel-scenarios`, `lap-detector-ac` and `track-sectors` need several games and can move once `game-servers` exists.

**Move on when** all three criteria hold.

## 6.2 Move live engineer tests

**Goal.** Live engineer packages own their tests, which take 315 s and run today with every backend change.

**Prerequisites.** 6.1.

**What keeps them in the backend**

|Test in `apps/backend/test/live-engineer`|Needs from `apps/backend`|
|---|---|
|`callout-baselines.test.ts`|`scripts/live-engineer/write-callout-baselines.ts`, `src/games/init.ts`|
|`moments.test.ts`|`scripts/live-engineer/moment-snapshot.ts`, `src/games/init.ts`|
|`multi-game-callouts-replay.test.ts`|`src/session-capture/replay-packets.ts`, `src/games/init.ts`|
|`race-events-independence.test.ts`|Check during the move|

**Files and symbols**

|File|Change|
|---|---|
|`apps/backend/src/games/init.ts`, `serverGameAdapters`, `initServerGameAdapters`|Move the list of server adapters to a package. `packages/game-catalogs` may only hold metadata, so create `packages/game-servers` **(new)** with a new tag that may depend on game packages; `composition` may not|
|`apps/backend/src/session-capture/replay-packets.ts`|Move to `packages/game-servers` too. It parses ACC and AC Evo packets itself, so `backend-core` may not hold it|
|`apps/backend/scripts/live-engineer/*.ts`|Move to `packages/live-engineer-core/scripts`, or to a test package if they need game servers|
|`apps/backend/test/live-engineer/**`|Move to a nested test package, for example `packages/live-engineer-replay-tests` **(new)**, because `live-engineer-core` may not depend on every game|
|`lefthook.yml`, catalog generation|Path `apps/backend/test/live-engineer/callout-baselines/**` changes|
|`apps/backend/test/integration/routes/engineer-recording-presets.test.ts`|Stays, because it tests backend routes|

**Tasks**

1. Check what else `games/init.ts` does. It also calls `registerRaceStrategyFeature`; that part stays in the app.
2. Create the package for server adapters and use it in the backend.
3. Move `replay-packets.ts` there and update `routes/dev/recording-support.ts`, `routes/dev/replay-routes.ts` and `runtime/live-engineer.ts`.
4. Move scripts, tests, baselines and moment files together.
5. Update the pre-commit path filter and the Race Engineer catalog check.

**Requirements**

- Baseline files move unchanged.
- The compiled app registers the same adapters in the same order. The order can matter, because packet detection asks adapters one after another.

**Edge cases**

|Case|Handling|
|---|---|
|The new package makes every game change run the replays|This is correct: the replays cover every game|
|Baselines are regenerated by habit during the move|Compare their Git content; it must be identical|
|Native modules load on import, such as `@libsql/client` on macOS|Keep the known macOS limitation documented; do not make it worse|

**Commands**

```bash
bun run race-engineer:catalog:check
CI=true bun packages/tooling/test/run-suite.ts integration --package @raceiq/live-engineer-replay-tests
```

**Acceptance criteria**

- `6.2-a`: AC11, with identical baselines.
- `6.2-b`: a change to a backend route reruns none of these tests.
- `6.2-c`: a change in `live-engineer-core` or in one game's parser reruns them.

**Validation.** S7 with one fault in a callout rule, S19.

**Rollback.** Revert the test move and the adapter package separately.

**Result.** `packages/game-servers` holds the server adapter list, in the same order, and the recorded packet reader. The four live engineer replay suites, their scripts and their byte-identical baselines are in `packages/live-engineer-replay-tests`. A backend change no longer selects them; a change in `live-engineer-core` or in any of the seven game packages does. `apps/backend/src/games/init.ts` stays as a small wrapper that also registers race strategy, so its 140 importers did not change. The recorded moments stay in `apps/backend/test/live-engineer/moments`, because their captures are stored under that path in the fixtures repository; the new package lists them as inputs.

**Move on when** all three criteria hold.

## 6.3 Move session capture code and tests

**Goal.** Session capture has one owner. Its tests take 181 s and run today with every backend change.

**Prerequisites.** 6.1.

**What moves.** Six of the 11 files in `apps/backend/src/session-capture`, 957 of 1,612 lines, go to `packages/backend-core/session-capture`. The others need game packages, which `backend-core` may not depend on.

|File|Lines|Destination|
|---|---|---|
|`split-manager.ts`, `split-migration.ts`, `split-runner.ts`, `split-windows.ts`|192, 164, 39, 36|`backend-core`|
|`live-source-reader.ts`|119|`backend-core`|
|`live-recovery.ts`|407|`backend-core`, after its worker factory is passed in|
|`live-game-codecs.ts`|370|Stays: it imports the parsers of eight games|
|`live-worker-entry.ts`, `live-worker-factory.ts`, `live-runtime.ts`|69, 9, 10|Stay: the worker loads the codecs, and `live-runtime.ts` registers it|
|`replay-packets.ts`|197|`game-servers`, in step 6.2|

`backend-core/session-capture/live-recovery.ts` already exists. It is not a copy: it defines `registerLiveCaptureRecoveryReplay`, and the app's file provides the replay that `live-runtime.ts` registers. The moved file therefore needs another name, such as `live-recovery-replay.ts`.

Users in the app: `routes/system/storage-routes.ts`, `runtime/shutdown.ts` and `runtime/startup-jobs.ts` for the split files, and `live-runtime.ts` for recovery.

**Tasks**

1. Move the four `split-*` files and update their users.
2. Move `live-source-reader.ts`.
3. Change `live-recovery.ts` to receive `createLiveCaptureWorker` as an argument from `live-runtime.ts`, still in the app. Merge this alone and check recovery.
4. Move it under its new name.
5. Move the tests that use only moved code. Tests that need real game parsers stay in the backend or go to a nested test package.

**Files and symbols.** The files above, `packages/backend-core/package.json` (exports, dependencies), `packages/backend-core/session-capture/README.md`, and the users above. The worker entry does not move, so the build configuration should not change; check that.

**Requirements**

- `raceiq.exe` stays one self-contained file. Worker entries must be included in the compiled binary.
- No migration, file format or file path on the user's disk changes.

**Edge cases**

|Case|Handling|
|---|---|
|The worker starts in development but not in the compiled app|Test the compiled build; worker paths are resolved differently there|
|A moved file turns out to need a game package|Keep it in the app and pass the function in; do not weaken the boundary rule|
|An interrupted recording from the previous version must still be recovered|Run recovery against a recording made before the change|
|Windows locks open files during a split|Run the split tests on Windows|

**Commands**

```bash
bun run build
bun packages/tooling/test/run-suite.ts integration --package @raceiq/backend-core
bunx turbo boundaries
```

**Acceptance criteria**

- `6.3-a`: AC11.
- `6.3-b`: with the compiled build, a live recording is captured, split, recovered after a forced stop, and replayed.
- `6.3-c`: `backend-core` depends on no game package.

**Validation.** S27, on Linux and Windows.

**Rollback.** One pull request per group of files. The disk format does not change, so reverting is safe.

**Result.** The four `split-*` files, `live-source-reader.ts` and the recovery replay (now `live-recovery-replay.ts`) are in `backend-core`, which still depends on no game implementation. The app passes the capture worker in, and the worker entry and build configuration did not change. Only `live-source-reader.test.ts` could move: the other tests start real game parsers, the worker or the app. `6.3-b` was checked with the compiled Windows app: it recorded four laps over UDP, was force-stopped, and after a restart all four laps had their full telemetry, before and after reprocessing. It then recorded two more.

**Move on when** all three criteria hold.

## 6.4 Narrow what features depend on

**Goal.** A change in a central package selects only the features that use the changed part.

**Prerequisites.** 5.3, so that the package graph is complete.

**What to expect.** In the simulation, average selected feature E2E time fell from 1,395 s to 1,108 s without edges to `backend-core`, and to 747 s without `shared` and `telemetry-core` as well. These are upper bounds; real code will not reach them. Splitting packages by folder gave no gain, so this step reduces dependencies instead.

**Files and symbols.** `package.json` of each feature, imports of `@raceiq/backend-core`, `@raceiq/shared` and `@raceiq/telemetry-core` in `packages/*/server` and `packages/*/ui`, and new contract modules where needed.

**Tasks**

1. For each feature, list what it imports from the three packages. Separate types, pure functions and services.
2. Rank edges by how often the central package changes and how much E2E time the edge selects.
3. For the highest edge, choose one solution:
   - Types only: move them to a small contracts package that rarely changes.
   - A pure function: move it to the feature or to a small package.
   - A database query used by one feature: move it into that feature's `server`.
   - A shared service: keep the dependency.
4. Replay 40 `main` commits after each change and record the average selected time.
5. Stop when a change saves less than 5% or needs an interface that exists only for the test selection.

**Requirements**

- The architecture must stay understandable. No package is created only to change selection.
- The build must really not depend on the removed package. Hiding a dependency, for example by passing it in, would bring back the original problem.

**Edge cases**

|Case|Handling|
|---|---|
|Behavior still reaches the feature through the running app, for example a changed query behind another route|Declare the feature whose route it calls. If selection would become unsafe, keep the edge|
|A type is also used to validate data|Move the schema with the type|
|Everything still depends on `shared`|Look at which files change most; perhaps only one of them has to move|

**Commands**

```bash
bun run test:affected-replay --commits 40
bunx turbo boundaries
fallow dead-code --type-aware --symbol-impact <file>:<export>
```

**Acceptance criteria**

- `6.4-a`: AC12 after every change.
- `6.4-b`: average selected E2E time is recorded after every change.

**Validation.** S8, S13, S18.

**Rollback.** Per change.

**Result.** The edges were ranked with the package graph, the recorded browser times and the last 150 `main` commits. Commits that touch at most six packages (97 of the 150) show the effect best, because broad refactors select everything anyway.

|State|Mean selected E2E time, 150 commits|97 narrow commits|
|---|---:|---:|
|Before|1,770 s|1,315 s|
|`assistant-ui` no longer depends on `lap-replay`|1,717 s|1,233 s (-6.2%)|

- The AI panel used one hook from `lap-replay`, so every replay change also ran the 1,108 s of strategy tests. The focus context now lives in `client-platform`, next to the other shared client state.
- The next best edge, `assistant-ui` to `settings`, saves 4.1% of the narrow commits and 1.9% of all commits. That is below the limit in task 5, so the step ends here.
- Removing every edge to `backend-core` would save 6.1% of the narrow commits, and every edge to `telemetry-core` 2.0%. No single one of those edges comes near 5%. The simulation in the plan promised more, but step 5.3 moved the graph since then.
- A gap was fixed on the way: a change in `assistant-ui` now selects the replay tests that use its AI panel.

**Move on when** the stop rule in task 5 applies.

---

# Step 7: audit whether each test is needed

## 7.1 Audit `race-strategy` and `lap-replay` E2E

**Goal.** Checks that do not need a browser run without one. These two features take 1,719 of 3,389 s of E2E test time.

**Prerequisites.** 2.5. Does not need steps 3 to 6.

**Start with the longest files**

|File|Seconds|
|---|---|
|`race-strategy` `stint-strategy`|354|
|`race-strategy` `race-plan-live`|163|
|`race-strategy` `race-plan`|128|
|`race-strategy` `strategy-recalculation`|93|
|`lap-replay` `analyse/workspace`|90|
|`lap-replay` `compare/spectate-focus`|86|
|`race-strategy` `race-plan-optimizer`|76|
|`lap-replay` `compare/spectate-preferences`|61|

**How to judge one test**

|Question|If yes|
|---|---|
|Does it check numbers or stored data that an API returns?|Move that part to an integration test against the routes|
|Does it check that the page shows a value?|One browser test per kind of display is enough; other values go to integration|
|Does it check layout, focus, scrolling, canvas or keyboard behavior?|Keep it in the browser|
|Does it start its own server only to change one setting?|Share a server within the file if tests stay independent|
|Does another test do the same steps with other data?|Merge them, or test the data in integration|

**Files and symbols.** `packages/race-strategy/test/e2e/*.spec.ts` and its `runtime.ts` (`StrategyRuntime`), `packages/lap-replay/test/e2e/**`, new files in each package's `test/integration`, the ledger and the timings file.

**Tasks**

1. Record in the ledger what each test protects, in one sentence.
2. Give each test a verdict: keep, shrink, demote, merge or delete.
3. For demote, merge and delete: write the replacement first, break the product behavior on purpose, and check that the replacement fails. Then remove the old test.
4. Do the longest files first, one file per pull request.
5. Update the recorded times. The planner then uses fewer runners by itself.

**Requirements**

- Each user journey keeps at least one browser test from start to finish.
- Requirement labels in test titles, such as `E2/E5` or `AF9`, refer to feature plans. The replacement keeps the label, so coverage of those requirements stays traceable.
- No target percentage. Tests are not removed to reach a number.

**Edge cases**

|Case|Handling|
|---|---|
|The fault is caught only by the browser test, because the defect is in the display|Keep it|
|Nothing catches the fault, not even the old test|The old test does not protect what it claims. Fix it or replace it; do not just delete it|
|The replacement needs private functions|Test through the route or public function instead|
|A test exists because of a past bug|Find the commit; the replacement must catch that bug|

**Commands**

```bash
bun packages/tooling/test/run-suite.ts integration --package @raceiq/race-strategy
bun run test:e2e --affected
```

**Acceptance criteria**

- `7.1-a`: AC10 for every removed or merged test.
- `7.1-b`: every test in both features has a verdict and a reason.
- `7.1-c`: E2E seconds and number of runners before and after are recorded.

**Validation.** S7.

**Rollback.** Per file.

**Result so far.** Every race strategy browser check has a verdict and a reason in `docs/plans/test-e2e-verdicts.csv`. Checks that never open a page now run as four new integration files, and the remaining specs share servers. `lap-replay` waits for pull request 593, which rewrites its specs.

**Move on when** all three criteria hold.

## 7.2 Audit everything else

**Goal.** Every remaining test has a reason to exist.

**Prerequisites.** 3.3; files should be in their final tier first.

**Order**

1. The other integration files over 10 s. 19 files were over this limit and took 1,039 of 1,201 s.
2. The other E2E features: `overlays` (367 s, of which `overlay-widgets` 187 and `overlay-practice-widgets` 114), `game-lmu` (`lmu-opponents` 192), Analyse (`cross-game` 127), Live (`channels` 74).
3. Unit files that check source text, wiring or default values.
4. The rest, only while working on that area for another reason. Unit tests take 65 s in total, so deleting them saves almost nothing.

**Files and symbols.** The test files, the ledger, both timing files, `docs/contributing/testing.md`.

**Tasks.** As in 7.1. In addition:

1. Look for the same assertion in several tiers and keep the cheapest one that catches the fault.
2. Use `fallow mutation --plan` to find possible faults. Running mutants executes tests many times and needs separate approval.
3. When finished, move the lasting rules from the ledger into the testing guide and archive the ledger.

**Requirements.** Same as 7.1. Test counts may only change through ledger entries.

**Edge cases**

|Case|Handling|
|---|---|
|A slow test protects against data loss|Keep it; look for a smaller input instead|
|Tests check generated files or catalogs|Keep one check that they are current, and remove copies of it|
|A test covers removed behavior|Delete it and name the commit that removed the behavior|

**Commands**

```bash
bun run test:integration
fallow mutation --plan --base <ref>
```

**Acceptance criteria**

- `7.2-a`: AC10.
- `7.2-b`: every integration file over 10 s and every E2E file has a verdict.
- `7.2-c`: total test time per tier before and after is recorded.

**Validation.** S7, S11.

**Rollback.** Per file.

**Result so far.** Every integration file with a recorded time over 10 s and every browser spec outside `lap-replay` was audited; pull request 593 rewrites those. The ledger gives a verdict and the new home of each moved check for the files that changed. Local times on a loaded Windows machine: `ac-evo-time-attack` 15 s and `ac-evo-free-roam-visit` 12 s (45 s and 46 s recorded in CI), `f1-rewind-live` 43 s (89 s), `raw-binary-storage` 6 s. A proposal to sample fewer frames in `iracing-parity.test.ts` was rejected, because it could miss short faults.

**Done when** all three criteria hold and AC1 to AC21 have recorded evidence in the plan.

---

# Which step covers which criterion

|Criterion|Steps|
|---|---|
|AC1|1.1, 1.4, 1.6, 2.10|
|AC2|1.6, 2.2|
|AC3|1.2|
|AC4|1.5, 3.2|
|AC5|2.2, 2.4, 2.5, 2.7|
|AC6|1.6, 3.5|
|AC7|2.4, 2.5, 2.7|
|AC8|3.4|
|AC9|3.5|
|AC10|2.6, 7.1, 7.2|
|AC11|3.2, 3.3, 6.1, 6.2, 6.3|
|AC12|5.1, 5.3, 5.4, 6.4|
|AC13|2.5|
|AC14|5.1, 5.3|
|AC15|2.5, 2.10|
|AC16|2.4, 2.5|
|AC17|5.1, 5.3, 5.4|
|AC18|3.2, 5.4|
|AC19|2.1|
|AC20|4.1, 4.3, 5.1, 5.3|
|AC21|1.3|

|Edge case|Steps|Edge case|Steps|
|---|---|---|---|
|E1|1.6|E14|1.5, 2.5|
|E2|1.6, 3.5|E15|1.5, 5.4|
|E3|2.2|E16|2.5|
|E4|1.3, 2.7|E17|1.4, 2.5|
|E5|2.3, 2.7|E18|2.5|
|E6|3.1, 3.3|E19|2.5|
|E7|3.2, 3.3|E20|5.1|
|E8|2.1, 5.4|E21|4.3, 5.1|
|E9|2.6|E22|4.3|
|E10|1.2, 3.3|E23|2.1|
|E11|2.5|E24|2.1|
|E12|2.4, 2.5|E25|4.2, 4.3, 5.1|
|E13|2.5|E26|5.1, 5.3|

# Decisions still open

These cannot be settled by reading the code. Each has a default, so work does not stop.

|Question|Settled in|Default|
|---|---|---|
|Which `GITHUB_*` variable breaks the nested run|1.1|Remove all of them; no need to know|
|Is the changed iRacing yaw a bug|1.2|Treat it as a bug until the commit shows it was intended|
|How long the recording tests take|1.3|Run them on `main` only if over 15 min|
|Can a feature's UI import its server's route type|5.1|Yes, as a type only; otherwise shared response types in `contracts/`|
|Should Compare and Live become packages|After 5.3|No, unless measurements show the need|

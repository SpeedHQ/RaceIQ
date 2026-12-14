# Turbo affected selection: coupling reduction plan

Status: approved order, not started.

Tooling-only. No UI/backend contract: every change is in workspace boundaries, Turbo configuration, and test selection tooling.

## Problem

`turbo run <test task> --affected` selects far more tests than a change can reach. Replaying the last 191 first-parent `main` commits through `turbo --dry=json` (current graph and config, each commit diffed against its parent):

|Measure|Value|
|---|---|
|Ordinary test files|616 across 37 owners|
|Average test files selected per commit|351|
|Commits selecting every test owner|57 of 191|
|Average needed when following runtime imports from each test file|~144|

Root causes, in order of measured cost:

1. **Root `package.json` is a global test input.** Every `test*` task lists `$TURBO_ROOT$/package.json`, so all 41 commits touching it (scripts, dependencies, release version) selected every test owner. Only tooling tests read it: `packages/tooling/test/tests/{owner-runner,paraglide-cache,paraglide-lifecycle,test-shards}.test.ts`, `packages/tooling-build/test/copy-duckdb-runtime.test.ts`, `packages/tooling-ui/test/storybook-build.test.ts`.
2. **`apps/backend/test` is a monolithic owner.** It holds 309 of 616 test files; 181 never reach `apps/backend/src` at runtime and test other packages (assistant 32, backend-core 31, shared 23, db 22, analysis-core 10, experiments 9, game-sdk 6, …). Any change in backend's 40+ dependencies reruns all 309.
3. **`lap-replay` is imported for contracts.** `settings`, `sessions-page`, `setups` import only types from `@raceiq/lap-replay/contracts`, but `lap-replay` depends on all seven games, `tracks-catalogue`, and `scene-3d`. `tooling` depends on `lap-replay` only for `packages/tooling/dev/evo-indy/serve.ts`.
4. **Hub packages are wide.** 441 test files reach `shared`, 236–283 reach every game's metadata. Package granularity cannot narrow this; file-level selection can.
5. **Graph hygiene.** `@raceiq/test-fixtures` has no declared dependents yet 137 files reference it (under-selection risk). 14 declared workspace dependencies are never imported. `game-sdk` and `db` import `game-ac-evo-metadata` directly. Release bumps edit `packages/shared/platform/runtime/app-version.ts` and the generated telemetry catalog, which embeds the version.

## Order

Phases run in this order; each is verified before the next starts: **A3 → A1 → A4 → A5 → A2**.

|Phase|Change|Expected avg test files/commit (replay)|
|---|---|---|
|baseline|—|351|
|A3|Split `lap-replay` contracts; move evo-indy dev server out of `tooling`|~348|
|A1|Root `package.json` only an input of tooling owners|~306|
|A4|File-level test selection inside Turbo-selected owners|~144|
|A5|Fixture dependency, dead dependencies, game-metadata layering, release version stamping|correctness; small selection gain|
|A2|Relocate package tests out of `apps/backend/test`|further cut on full-owner fallbacks|

Estimates are from the simulation; each phase records its measured result.

## A3: lap-replay contracts and evo-indy

### Scope

- New workspace `packages/lap-replay-contracts` (`@raceiq/lap-replay-contracts`), tags `contracts`. Runtime/type dependencies limited to `@raceiq/shared` and `@raceiq/analysis-core` (type-only `LapInsight`/`LapDetectorCoverage`).
- Move from `packages/lap-replay/contracts/`: `replay.ts`, `replay-wire.ts`, `spectate.ts`, `opponents.ts`, `corner-action.ts`, `messages.ts` (if its imports stay within the allowed dependencies), and `ReplayPanelLayout` out of `host.ts`.
- `host.ts` stays in `lap-replay` (`@raceiq/lap-replay/contracts` keeps only host types) because it needs `scene-3d`, `tracks-catalogue`, React and Base UI types.
- Clean cutover: update every importer (client, assistant-ui, settings, sessions-page, setups, backend tests, `packages/game-lmu/test`, lap-replay itself). No re-exports from the old path for moved symbols.
- Remove `@raceiq/lap-replay` from `settings`, `sessions-page`, `setups` package.json; add `@raceiq/lap-replay-contracts`.
- Move `packages/tooling/dev/evo-indy/` into `packages/lap-replay/dev/evo-indy/` (it already consumes `@raceiq/lap-replay/dev/evo-scene`); update README paths and any script references; drop `@raceiq/lap-replay` from `packages/tooling/package.json`.

### Non-goals

- `assistant-ui` keeps its `lap-replay` dependency: it uses `useCornerFocusController` from `@raceiq/lap-replay/ui`. Its contract imports still move to the new package.
- No behavior change to replay, settings, sessions, setups.

### Acceptance

- **AC-A3.1** `settings`, `sessions-page`, `setups`, `tooling` declare no `@raceiq/lap-replay` dependency, and `turbo boundaries` passes.
- **AC-A3.2** Turbo dry run with a `packages/lap-replay/ui/**` change selects none of `settings`, `sessions-page`, `setups`, `tooling`, `tooling-selection-tests` for `test:unit`/`typecheck`.
- **AC-A3.3** A change to a moved contract file still selects every consumer (lap-replay, client, assistant-ui, settings, sessions-page, setups, game-lmu tests).
- **AC-A3.4** `bun run typecheck`, `bun run lint` pass; unit tests of lap-replay, settings, sessions-page, setups, assistant-ui pass.
- **AC-A3.5** `bun packages/lap-replay/dev/evo-indy/serve.ts --help` (or start without a kspkg argument) fails with its own usage error, not a module resolution error.

### Edge cases

- `replay-wire.ts` has runtime code (encoders); the new package needs `transit`/`typecheck`/`lint` scripts and a `turbo.json` with tags like other contract packages.
- `check-feature-boundaries.ts` may enumerate feature contract paths; update it if it references `lap-replay/contracts`.
- Boundary tags: `contracts` denies `metadata`, `algorithm`. `analysis-core` is tagged `algorithm`; if the tag rule rejects it, move the two insight types into `shared` instead of loosening the rule.

## A1: root package.json input

### Scope

- Remove `$TURBO_ROOT$/package.json` from `test`, `test:unit`, `test:tooling`, `test:integration`, `test:e2e:recordings` inputs in root `turbo.json` and from per-package overrides that copy the list (e.g. `packages/telemetry-core/turbo.json`).
- Add it back only in the `turbo.json` of owners whose tests read it: `@raceiq/tooling`, `@raceiq/tooling-build`, `@raceiq/tooling-ui` (use `$TURBO_EXTENDS$`).
- `bun.lock` stays as Turbo handles it (per-package external dependency diffing).

### Acceptance

- **AC-A1.1** Dry run of a diff touching only root `package.json` scripts selects only the tooling owners for `test:unit`/`test:tooling`.
- **AC-A1.2** A root `package.json` change still selects `packages/tooling/test` tooling tests (the readers above).
- **AC-A1.3** `turbo-inputs.ts` generation and `packages/tooling/test/selection` tests pass.

### Edge cases

- Workspace list changes in root `package.json` alter the package graph; Turbo detects that from the graph itself, not from task inputs. Verify with a dry run that adding a workspace still selects it.

## A4: file-level test selection

Status: implemented. `run-turbo.ts` builds a selection plan (`import-graph.ts`) from the affected SCM range and exports `RACEIQ_TEST_SELECTION` (path to the plan JSON, pass-through env) and `RACEIQ_TEST_SELECTION_DIGEST` (sha256 of the plan JSON, part of the Turbo cache key). `run-suite.ts` filters each owner/suite when `RACEIQ_TEST_SELECTION` is set; without it every suite runs in full.

Measured (`bun run test:affected-replay --commits 60`, unit + integration + tooling): owner-level 343 files per commit, file-level 210 (unit 116, integration 80, tooling 14). AC-A4.1 (≤ 160) is not met. Pure import-closure selection accounts for about 144; global inputs (`.env.development`, `bunfig*.toml`, `turbo.json`, test runner sources, root dependency bumps in `bun.lock`) disable selection on about a quarter of commits and add about 50. Backend integration stays near-whole because its preload reaches most of the app, which is A2 scope. AC-A4.2 (paired pass/fail replay) has not been run.

### Scope

- Extend `packages/tooling/test/run-suite.ts` (and the affected path in `run-turbo.ts`) so that, inside an owner Turbo already selected, only test files whose runtime import closure contains a changed file run.
- Import graph: `Bun.Transpiler.scanImports` over `apps/**` and `packages/**` TS sources; resolve relative paths, `@/` (client), and `@raceiq/*` through each workspace's `exports` map (exact and `*` patterns).
- Changed files come from the same SCM range Turbo uses (`TURBO_SCM_BASE`/`TURBO_SCM_HEAD`, plus uncommitted changes when head is unset).
- Add a replay command (`bun run test:affected-replay`) that measures selection over the last N first-parent commits; register it in root `package.json` and document it in `AGENTS.md` Commands.

### Safety fallbacks (all → run the whole owner)

- Any changed non-TS file in the owner, in `packages/test-fixtures`, or referenced from the owner by path.
- Changed preload, bunfig, `*-files.txt`, test-support, or global inputs.
- Any unresolved `@raceiq/*` or relative specifier in a selected test's closure.
- Any test file using `mock.module`.
- No SCM range (shallow clone, missing base): current behavior, full owner.
- CI on `main` and `bun run test:all`: unchanged full selection.

### Acceptance

- **AC-A4.1** Replay over the last 191 commits averages ≤ 160 selected test files.
- **AC-A4.2** For a sample of ≥ 20 replayed commits, running the owner-level selection and the file-level selection gives the same pass/fail set (no test that fails under the owner run is skipped).
- **AC-A4.3** A change only to a fixture JSON under `packages/test-fixtures` runs every owner that references it.
- **AC-A4.4** `bun run test --affected` with no changes runs zero test files and exits 0.

## A5: graph hygiene

### Scope

- Declare `@raceiq/test-fixtures` as a dev dependency of every workspace that reads it.
- Remove the 14 declared-but-unused workspace dependencies (tooling-marketing → game-catalogs; telemetry-processor → test-support; setups, settings → telemetry-core; game-sdk → game-catalogs, game-iracing-metadata; game-lmu, game-kunos → game-catalogs; game-fm-2023 → backend-core; game-ams2 → test-support; game-ac-evo → db; frontend-contract-tests → lap-replay, backend-core; backend-core → game-fm-2023-metadata; assistant-ui → analysis-core, e2e-support, telemetry-core; raceiq-e2e → tooling-data, lap-replay). Confirm each with `fallow dead-code --trace-dependency` before removal.
- Move AC Evo setup rule data out of `game-sdk/src/setups/rules/catalog.ts` and AC Evo discovery out of `db` behind the game adapter registry, so `game-sdk` and `db` stop importing `game-ac-evo-metadata`.
- Stop embedding the app version in the generated telemetry catalog; keep `app-version.ts` stamping.

### Acceptance

- **AC-A5.1** Fixture-only change selects its consumers at owner level (Turbo dry run).
- **AC-A5.2** No workspace declares an unused workspace dependency (rerun the declared-vs-imported check).
- **AC-A5.3** A `game-ac-evo-metadata` change no longer selects `game-sdk` or `db` dependents that do not import AC Evo.
- **AC-A5.4** A release version bump changes no generated catalog file; `telemetry:catalog:check` passes.

## A2: relocate backend package tests

### Scope

- Move the 181 `apps/backend/test/**` files that never reach `apps/backend/src` into the test root of the package they exercise, update `unit-files.txt`/`integration-files.txt` shard lists, and add required dev dependencies.
- Tests that need backend preloads or a running backend stay.

### Acceptance

- **AC-A2.1** `bun run test:shards` passes; every moved test passes in its new owner.
- **AC-A2.2** Replay shows reduced average selection versus post-A5 owner-level fallback runs.
- **AC-A2.3** No test file is lost: total discovered test files before and after are equal.

## Verification per phase

1. Turbo dry runs (`bun packages/tooling/test/run-turbo.ts test:unit typecheck --affected --dry=json` with `TURBO_SCM_BASE`/`TURBO_SCM_HEAD`) for each phase's acceptance scenarios.
2. Replay measurement (A4 onward via `test:affected-replay`).
3. `bun run typecheck`, `bun run lint`, and focused tests of changed owners.
4. `UNRELEASED.md` `### Internal` note once per phase.

## Open decisions

- Execution mode (orchestrated workers vs inline) and milestone commits per phase: to confirm before A3 starts.

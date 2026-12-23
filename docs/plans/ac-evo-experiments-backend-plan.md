# AC Evo experiments backend plan

Status: implemented. See [Completion](ac-evo-experiments-contract.md#completion) for results; M1 is still open.

Contract: [shared behavior and API](ac-evo-experiments-contract.md)

UI plan: [UI and wireframes](ac-evo-experiments-ui-plan.md)

ADR: [Decision record](../adr/0025-server-owned-experiment-runs.md)

Outcome: the server owns experiment runs, only stores matching laps, protects setup history, and feeds the same run state to the page, overlay and Race Engineer.

## Current behavior

- `packages/db/active-experiment.ts` holds one ID in memory. `ExperimentWorkspace.tsx` sets it every 5 seconds and clears it on unmount.
- `doInsertLap` in `packages/backend-core/db/lap-mutation-queries.ts` stamps every saved lap with that ID and the HEAD version. It does not compare game, car or track.
- Versions store `setup_path` only. Overwriting the file changes history.
- `POST /api/experiments` already accepts an experiment without a base.
- `POST /api/tunes/place-setup` treats an existing filename as success without comparing content.
- AC Evo library imports keep the source in `settings.carSetupBase64`. `patchCarSetup` can write only the fields in `WRITABLE_CARSETUP_KNOBS`.
- AC Evo reports `car reset`, `track limits`, `incomplete` and `game reported invalid` as lap reasons.
- The latest migration is version 100.

## Tasks

| ID | Deliverable | Write scope | Needs | Criteria |
| --- | --- | --- | --- | --- |
| B1 | Shared run types and migration | `packages/shared/racing/experiments/run.ts`, `packages/db/schema.ts`, `packages/db/migrations.ts`, `packages/db/experiment-run-queries.ts` | none | A8, A12, A16 |
| B2 | Run service and lap matching | `packages/backend-core/experiments/`, `packages/backend-core/db/lap-mutation-queries.ts`, `packages/setups/server/experiments/run-routes.ts`, `lifecycle-routes.ts`, `index.ts`; removes `packages/db/active-experiment.ts` | B1: tables and types | A8–A10, A12, A14, A15, A17–A19 |
| B3 | Setup copies, detection and placement | `packages/setups/server/experiments/version-routes.ts`, `packages/setups/server/tunes/`, `packages/db/experiment-version-queries.ts`, AC Evo track catalog queries | B1: copy columns | A1–A4, A13, A16 |
| B4 | Setup chat without a base | `apps/backend/src/experiments/`, `apps/backend/src/routes/tune-chat-routes.ts` | none | A5 |
| B5 | Race Engineer callouts | `packages/live-engineer-core/`, `apps/backend/src/runtime/live-engineer.ts` | B2: run events | A10, A11 |
| B6 | Server integration tests and E2E fixtures | `packages/setups/test/`, `apps/e2e/tests/tunes/experiments.spec.ts` | B2, B3, UI tasks: real integration | all |

B3 and B4 can run beside B2. B1 owns the only migration. Tasks report changed paths and gaps to the main session, which runs the checks and owns integration.

### B1: types and migration

- Export the contract's run types and Zod request schemas from `run.ts`. Clients and server import these; do not copy them.
- Append migration 101 and update the Drizzle schema. Never edit released migrations.
  - `experiment_runs`: experiment, version, state, pause and end reasons, target, revision, setup confirmation time, unknown-session permission, start and end times.
  - A partial unique index allows one row whose state is not `ended`.
  - `laps.experiment_run_id`, nullable.
  - `experiment_versions.setup_content` BLOB and `setup_sha256`, nullable. F1 keeps using `setup_snapshot`.
- On first start after the migration, copy readable setup files into versions that have none. A missing file must not block startup (X16).

### B2: runs and lap matching

- Read the open run and the lap's session inside `doInsertLap`. Compare game, `car_id` and exact `track_id`, then check session type and state.
- Matching lap, confirmed setup: set experiment, run and version.
- Matching lap, waiting for setup: set experiment and run, leave version empty.
- Any mismatch: save the lap normally with no experiment fields.
- End the run when a new live session has a different known identity. Do this at session start, before its first lap.
- Pause on lost game data and on server start. Never end for a pit stop or a session restart with the same identity.
- Change state and revision in one database write. Broadcast only after it commits.
- When HEAD moves through any existing route, return the open run to `waiting-setup`.
- Map existing lap reasons to contract reasons. Pace-lap and pit rules reuse `isPaceLap` and `isPitCycleLap`.
- Use the existing arm comparison for `verdict`; do not add another statistic.
- Remove `/activate` and `/deactivate`. The UI removes its callers in U1, in the same change.
- Use Effect for new asynchronous service code, following the installed version and `effect-solutions` guidance.

### B3: setup files

- Return one track option per layout with its exact ID and setup folder.
- Compare bytes before reusing a filename. Pick the next free `(n)` suffix without a race: create the file exclusively and retry on conflict.
- Keep the existing real-path guard on every read and write.
- Patch an edited library setup with `patchCarSetup`. Compare it with the original's decoded values to find edits that cannot be written.
- Offer a detected file only after size and hash match across two scans. The client polls while the checklist or run panel is visible; do not add a permanent file watcher.
- Store file bytes whenever a setup version is created, including versions written by the Setup Engineer.
- Correct the AC Evo folder source: `Saved Games/ACE/Car Setups`.

### B4: chat without a base

- Give the Setup Engineer a normal "no setup yet" context. It may discuss symptoms and must not offer `apply_changes`.
- `loadActiveExperimentContext` keeps returning a failure to tools that need a setup.
- Driver Coach appears not to require a setup. Prove this in E1 and change it only if that fails.

### B5: Race Engineer

- Add an Experiment callout family with: run started, lap rejected, target reached, setup found, and optional lap counted.
- The run service supplies these events. Telemetry detectors do not calculate experiment state.
- Rank every experiment event below spotter, safety, flag, damage and fuel events. Drop an experiment line that is no longer current when its turn comes.
- Add fixed lines for `en`, `de`, `es`, `fr`, `it`, `nl` and `pt`. No model call.
- Read the count from the event's run view. Do not count laps in the voice engine.
- Update the callout registry and run `bun run race-engineer:catalog`. Only AC Evo is marked supported.

## Edge cases

| Cases | Owner |
| --- | --- |
| X8–X13, X15 | B2 |
| X1–X7, X14, X16 | B3, with migration support from B1 |
| Spoken fallback for X12 | B5 |

## Verification

Use shared scenarios E1–E12. Extend `packages/setups/test/e2e/disposable-lifecycle.spec.ts`, `f1-lifecycle.spec.ts` and `apps/e2e/tests/tunes/experiments.spec.ts`.

Add focused integration tests for concurrent starts, HEAD changing while a lap is saved, exclusive filename creation, and migration from version 100. Run the backfill twice to prove it does not replace a stored copy.

After all writers stop: `bun run typecheck`, `bun run lint`, the focused tests, `bun run race-engineer:catalog:check`, then the shared E2E scenarios.

## Risks

- **Page activation is removed for all games.** ACC and F1 therefore need the run controls in the same release.
- **Setup copies grow the database.** Files are small, but record their total size during E9.
- **Old experiments may lack an exact layout.** They must ask instead of guessing.

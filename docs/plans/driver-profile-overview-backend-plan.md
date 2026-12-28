# Driver profile overview: backend plan

Contract: [driver-profile-overview-contract.md](driver-profile-overview-contract.md) · UI: [plan](driver-profile-overview-ui-plan.md)

Status: implemented, both steps.

## Scope

Step 1 serves `DriverProfileOverview` and scopes the insight backfill. Step 2
grounds the AI summary in it. No schema migration, detector change or insight
version bump. `DriverFingerprint` keeps its shape, so saved runs stay readable.

## Step 1: overview

1. **Shared types.** Add `packages/shared/racing/driver-profile/overview.ts` and
   move `TrendDirection` there. Shared prerequisite: land first.
2. **Trail-brake ratio.** `driving-core.ts` stores the ratio only as text
   (`12/18 brake zones (67%)`). Move that formatting into an exported helper
   with a matching parser beside it, and use both. Output stays byte-identical,
   so cached laps are usable immediately. A structured field would need a
   version bump and force every stored lap to be re-analysed. Unparseable text
   means the lap has no ratio.
3. **Pure builder.** Add `packages/backend-core/driver-profile/overview.ts` for
   traits, strength, next, faults and pace. Inputs: laps, cached insights with
   unavailable detectors, race results, career totals, supported capabilities,
   `now`. No database or clock access. Reuse `repeatabilityStats`, `median`,
   `isPaceLap`, `rollUpDetectors`, `rankWeaknesses`, and the trend's benchmark
   and direction helpers. Roll-up must accept per-detector checked-lap counts;
   existing callers keep their results.
4. **Cached insights.** `getCachedLapInsightsBatch` omits unavailable
   detectors. Expose a cached read in `metrics-store.ts` that returns both, in
   batches within SQLite's bind limit, without falling back to computing.
5. **Career query.** Sum `dashboard_month_entities` for one game in
   `packages/backend-core/db/dashboard-queries.ts`. Reuse the dashboard's track
   identity resolution so circuit counts agree. `/api/dashboard` cannot serve
   this because it caps ranges at 366 days.
6. **Lap and race queries.** Load the 180-day pool with the same ownership rules
   as `getLapMetaForProfileScope`, selecting only needed columns. Read all-time
   car and track bests as an aggregate, not as lap rows. Load `session_results`
   race rows with both positions.
7. **Grid support.** Declare native grid-position support on the server game
   adapter, true for F1 25 only. Do not branch on game id in the builder.
8. **Route.** Add the endpoint to `apps/backend/src/routes/driver-routes.ts`.
9. **Backfill filter.** Add `gameId` and `since` to `LapInsightBackfillSchema`
   and `backfillLapInsights`.
10. **Docs.** Update `packages/backend-core/driver-profile/README.md`.

`GET /api/drivers/profile` still reads up to 30 laps of telemetry for the
physics gauges. The UI calls it only when Details opens, so the main page no
longer pays for it. Caching those summaries would need a migration; revisit only
if Details is measurably slow.

### Calibration gate

Before the UI is finalised, run the builder over seeded laps for every game and
record the score distribution. If a fault trait lands above 95 or below 5 for
most games, stop and propose revised contract weights. Do not tune silently.

## Step 2: grounded AI advice

Starts after step 1 passes its acceptance.

1. Extend `DriverProfileSummarySchema` with `advice`. Keep one strict schema for
   model output and one reader that defaults missing `advice` for stored runs.
2. Rewrite `buildDriverProfilerPrompt` and the `driver-profiler` agent
   instructions to use the overview. Omit unmeasured traits rather than sending
   zeros. Remove the rules that ban advice and fault ids; keep the bans on
   invented corners, cars, tracks and times.
3. In `runner.ts`, build the overview once per run and reject `faultId` values
   that are unknown or repeated, through the existing failed-run path.
4. Add a prompt version to `driverProfilePoolKey`. Background runs still start
   only after five new laps.
5. Update the README, which currently states that prompts contain trend evidence
   only.

## Verification

Step 1:

- Builder tests: window boundaries, minimums, worst-per-lap penalty, unavailable
  detectors, reason precedence, ties, racecraft thresholds, fault order, weekly
  buckets.
- Trail-brake helper: round trip, zero zones, unrecognised text.
- Route integration test on a migrated database: AC1-AC3, AC5, AC7, AC11, and
  the 400 response.
- Backfill: filtered, unfiltered and resumed paging.
- Seed data for contract scenarios E2-E6, E9, E11, E13 and E16.

Step 2:

- Update `prompt.test.ts` and `runner.test.ts` for the new evidence rules,
  unknown and repeated faults, old stored runs and the changed pool key.
- Stub provider and old-format run for E14 and E15.
- One manual run on a configured provider to judge advice quality.

Each step ends with `bun run typecheck` and `fallow audit`.

## Acceptance

Owns AC1-AC5, AC7, AC11, the server halves of AC6 and AC12, and the data for
AC10. Handles EC1-EC8, EC13, EC14, EC16 and the stored-run half of EC15. A step
is complete only when its contract scenarios pass against the integrated app.

## Risks

- **Sparse history.** Laps without cached insights reduce coverage. The analyse
  action and explicit coverage handle this.
- **Period mismatch between steps.** Until step 2, AI text describes the latest
  30 laps while the page uses 90 days. The UI labels it.
- **Detector changes.** A future insight version bump makes older laps
  unanalysed until backfilled, so scores never mix versions.
- **AI overreach.** Validation proves which fault is cited, not that the wording
  is good advice. Measured evidence always sits beside it.

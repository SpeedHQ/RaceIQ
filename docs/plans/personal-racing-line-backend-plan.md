# Personal racing line: backend plan


Status: implemented and verified.
Contract: [personal racing line](personal-racing-line-contract.md). UI counterpart: [UI plan](personal-racing-line-ui-plan.md).

## Scope

- In scope: the envelope fit, line generation, speed profile, corner targets, cache and worker, both routes, the insights fallback, and the AI lap evidence for `acc`, `ac-evo` and `fm-2023`.
- Out of scope: other games, live/HUD brake markers, a minimum-lap-time (OCP) solver, and profile scoping.

## Owned files

- `packages/shared/racing/tracks/racing-line.ts`: solver, speed profile, `cornerTargets` (spike, promoted).
- `packages/analysis-core/src/racing/analysis/laps/grip-envelope.ts`: envelope fit (spike, promoted and reworked for D3).
- `packages/backend-core/racing-line/` (new): `build.ts` (basis selection, fit, solve), `compare.ts` (lap projection and deltas), `worker.ts`.
- `packages/db/schema.ts`, `packages/db/migrations.ts` (v88), `packages/db/racing-line-cache-queries.ts` (new).
- `packages/session-analyse/contracts/racing-line.ts` (new Zod schemas for the contract), `packages/session-analyse/server/routes.ts`.
- `packages/backend-core/lap-analysis/insights.ts`: generated-line fallback.
- `packages/assistant/src/mastra/tools/lap-evidence.ts`: corner deltas.
- Removed once promoted: `apps/backend/scripts/tracks/racing-line-coach.ts`, `packages/tooling-data/src/tracks/racing-line-spike.ts`.

## Tasks

1. **Saturation by semantics (D3).**
   - Read slip angle, normalized slip angle and combined slip through the telemetry resolver (`compileTelemetryResolver`), never through raw field names.
   - Radian slip uses the knee of the slip/lateral curve. Ratio slip is saturated at ≥ 1. Braking is saturated at full pedal (≥ 90%), lockup, or combined slip ≥ 1.
   - Reject acceleration spikes before binning: drop samples outside 3 × the bin's interquartile range, and apply a 5-frame median filter to `AccelerationX`/`AccelerationZ`. The FM spike saw 38 m/s² frames.
2. **Basis selection.**
   - Clean laps for `(gameId, trackId, carId)` via `selectCleanLaps`, plus laps invalid only for track limits (D1), scoped and pace-cut as the contract's basis scope and R6 define, then capped at the fastest 10.
   - Decode in one batch with `getLapsByIds`. Fewer than 2 laps → `too-few-laps`.
   - Before fitting, drop the frames that the wheels-outside detector (task 2a) excludes.
2a. **Wheels outside the track (D4).**
   - Depends on the [wheels off track insight plan](wheels-off-track-insight-plan.md), which owns `track-excursions.ts`. This plan only consumes `fittingMask` and `trackExcursions`.
   - The lap comparison returns `excursions[]` and per-corner `wheelsOut` from the same module, so the insight and the racing line never disagree.
3. **Generation.**
   - Boundaries come from `getTrackBoundariesById`. None → `no-track-boundaries`.
   - Solve the line, profile it with `envelopeLimits`, then compute `cornerTargets`, the per-station `phase` and `predictedLapTime`.
   - Check R3 against the basis laps → `coordinate-mismatch`.
   - Map each apex to a curated segment key with `resolveLapSegments`, using fraction = `apexAt / length` (projected onto the segment fractions' reference line). Use `null` when the track has no curated segments.
4. **Solver budget.**
   - ADMM took 0.5–4.5 s per GP track and 21 s, unconverged, on the Nordschleife.
   - Warm-start each pass from the previous solution and switch the inner loop to a projected Newton/active-set method on the same O(n) factor.
   - Target: under 2 s at 3 m spacing on every bundled ACC/AC Evo/FM track. Stations beyond 6,000 move to 5 m spacing.
5. **Cache and worker.**
   - Table `racing_line_cache(game_id, track_id, car_id, lap_set_hash, algorithm_version, payload, computed_at)`, primary key `(game_id, track_id, car_id)`. Add the migration, schema and queries modules.
   - The route computes the current `lapSetHash` from lap metadata alone. On a hash or version mismatch it enqueues one job per key (deduplicated) and returns `computing`. The worker writes the row.
   - A lap save or reprocess does not compute anything. The next request detects the new hash (R4).
6. **Routes.**
   - Both operations in `session-analyse/server/routes.ts`, validated by the contract schemas and exposed through `AppType` for Hono RPC.
   - The lap comparison reuses the cached line and never triggers a full solve inline.
7. **Insights and AI.**
   - When no bundled raceline exists, `resolveRacingLineReference` returns `source: "generated"` from the cache when it is `ready` for the lap's key. `driving-advanced.ts` accepts `generated`. Bump `STATIC_LAP_ANALYSIS_VERSION`.
   - `lap-evidence` adds the corner deltas when they are available.
8. **Cleanup.** Delete the spike CLIs. Add an `UNRELEASED.md` Features bullet (shared with the UI plan).

## Edge cases

| Case | Handling | Criteria |
| --- | --- | --- |
| FM normalized slip, no full-pedal braking | D3 ratio thresholds; combined slip marks braking saturation | B2 |
| Acceleration spikes | IQR rejection plus median filter before binning | B2 |
| Driver never saturated in a speed bin | Bin is `demonstrated`; the curve clamps to the nearest saturated bin (R1) | B3 |
| Wheels on kerbs, grass or gravel | Frames with 2 or more wheels out, padded by 0.5 s, are excluded from the fit and from R3 (D4) | B9 |
| Lap with a 4-wheel excursion (track-limit invalid) | Basis-eligible per D1; only its excursion frames are removed | B9 |
| Track edge pairs that do not cross-section cleanly (hairpins, pit merge) | Nearest-centre search with a full rescan when the hint jumps more than 50 m | B10 |
| No saturated lateral or braking bins at all | `insufficient-data` with the fitted `envelope` | B3 |
| Boundaries in a different frame than telemetry | R3 → `coordinate-mismatch` | B5 |
| Track with disconnected `additionalSections` | Use primary edges only | B1 |
| Chicane or esses with no full throttle between zones | One merged corner complex (`cornerTargets`) | B6 |
| Lap starts mid-corner or crosses the start line | Windowed projection relative to each corner's origin | B6 |
| Concurrent requests for the same stale key | One queued job per key | B4 |
| Lap of a different car on the same track | Different key; never mixed | B1 |
| Narrow sections (width < 2 × margin) | Station pinned to the centre | B1 |

## Acceptance criteria

- B1 (IC1): ACC, AC Evo and FM seeded keys produce `ready` lines that stay inside the boundaries minus the margin at every station.
- B2 (IC1): the FM fixture fits saturated lateral and braking bins. Acceleration spikes are rejected; no fitted bin exceeds a physically implausible 6 g (the FM Valkyrie AMR Pro legitimately sustains about 4.2 g braking at 80–85 m/s).
- B3 (IC3): a key whose only saturated data is braking returns `insufficient-data/no-saturated-lateral` with the envelope.
- B4 (IC4): adding an eligible lap changes the hash. Two concurrent requests enqueue one job, and both observe `ready` afterwards.
- B5 (IC3): boundaries translated by 50 m return `coordinate-mismatch`.
- B6 (IC2): ACC Brands Hatch yields 9 corners, and every basis lap gets a `corners[]` entry per corner with the documented signs.
- B7: solver time stays under 2 s on every bundled track for the three games (task 4).
- B8: a lap on a track without a bundled raceline gets `source: "generated"` insights once the line is ready.
- B10: `generator.limits` and each corner's `apexLateral`/`entryBraking` equal `envelopeLimits(envelope)` at their speeds; `margin` and `spacing` are the values passed to the solver.
- B9: on the seeded AC Evo track-limit laps, a detected excursion with 3 or more wheels out contains each native invalid frame. Valid basis laps have no excursion with 3 or more wheels out between their first and last 100 frames (2-wheel kerb use is expected). The fit excludes excursion frames.
- B10: the per-frame wheel count runs in O(frames). A 7,000-frame lap takes under 50 ms.

## Verification

- **E2E (owner: backend), per game in `apps/backend/test/racing-line/` (game packages do not depend on session-analyse):** replay the seeded fixture through the real import pipeline, then call both routes through the app and assert B1, B2, B6 and the IC1/IC2 response shapes.
- **Integration:**
  - Hash change → `computing` → `ready` (B4).
  - Translated boundaries (B5).
  - Excursion agreement with native invalid frames (B9).
  - Braking-only envelope (B3).
  - Unsupported game and too few laps (IC3).
- **Unit, only where E2E is too coarse:** knee detection on synthetic slip curves; the zone merge in `cornerTargets`.
- **Timing:** `bun run tracks:racing-line-bench` over every bundled track for every supported game, run once at the end (B7). Document it in this plan and in `CLAUDE.md` commands.
- **Gates:** `bun run typecheck`, `bun run lint`, the changed test files, and `bun test packages/tooling-release/test/unit/changelog.test.ts`.

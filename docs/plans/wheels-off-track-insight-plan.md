# Wheels off track: static insight plan

Status: implemented.

Backend-only: the static insight list (`LapInsight[]` and detector coverage) is already rendered generically by the replay `InsightPanel` and the Analyse data panel, so no UI contract is needed. The [personal racing line](personal-racing-line-contract.md) reuses the same detector (its D4) and depends on this plan landing first.

## Outcome

Every lap with aligned track boundaries gets a **Wheels Off Track** static insight: one finding per excursion where 2 or more wheels left the track, at the frames where it happened, with the number of wheels, the duration and the corner. Laps with no aligned boundaries report the detector as `unavailable` with a reason, never as `checked`.

## Scope

- In scope:
  - Detection geometry.
  - The detector slot.
  - Analysis context resolution.
  - The version bump and backfill.
  - The driver-profile detector list.
  - Games: `acc` and `ac-evo` (native track limits), and `fm-2023` (calibrated boundaries). Spike: median 2.0 m to centre on FM track 5.
- Out of scope:
  - A new UI.
  - Time-loss quantification.
  - Changes to lap validity. The game's own validity flag stays authoritative.
  - Other games: they return `unavailable` until their boundaries are verified.

## Owned files

- `packages/analysis-core/src/racing/analysis/laps/track-excursions.ts` (new): `wheelsOutside`, `trackExcursions`, `fittingMask`. Shared with the racing line.
- `packages/analysis-core/src/racing/analysis/laps/insights/track-limits.ts` (new): the detector.
- `packages/analysis-core/src/racing/analysis/laps/insights/types.ts`: `INSIGHT_DETECTORS` entry `{ id: "driving-wheels-off-track", category: "driving", label: "Wheels Off Track" }`, `INSIGHT_ORDER.wheelsOffTrack: 38`, and `LapAnalysisContext.trackBoundaries?: TrackBoundaryReference`.
- `packages/analysis-core/src/racing/analysis/laps/insights/scan.ts`: run the detector and set the unavailable reasons.
- `packages/backend-core/lap-analysis/insights.ts`: resolve boundaries in `resolveLapAnalysisContext`; bump `STATIC_LAP_ANALYSIS_VERSION` to 18.
- `packages/backend-core/driver-profile/detectors.ts`: add the id. It is a weakness, not descriptive.
- `packages/analysis-core/src/racing/analysis/laps/README.md`: one line for the new modules.

## Rules

- W1 (geometry, shared with racing-line D4):
  - Wheel contact points come from `PositionX`/`PositionZ` and `Yaw`, with forward = `(sin Yaw, cos Yaw)`. Offsets are ±1.35 m along and ±0.8 m across the car, unless car dimensions are known.
  - A wheel is out when it lies beyond the left or right edge of the boundary cross-section nearest the car.
  - The search is O(frames) with a moving hint, plus a full rescan when the nearest centre is more than 50 m away.
- W2 (findings):
  - Runs of at least 3 frames, merged across gaps under 0.2 s.
  - A finding needs 2 or more wheels out at some frame of the run.
  - Two insights, following the one-insight-per-id convention: `driving-wheels-off-track` (`warning`) holds runs with 4 wheels out or a native validity drop; `driving-wheels-off-track-partial` (`info`) holds runs with 2–3 wheels out. Coverage reports both under the `driving-wheels-off-track` detector.
  - `occurrencePackets` are run starts and `frameIndices` run midpoints. The detail names the curated corner (else the named segment, else the lap percentage) from `resolveLapSegments`, plus the seconds out.
  - `timeLossS` is absent.
- W3 (evidence): `evidenceSource: "native"` when the game's own validity flag (`acc.isValidLap`) drops inside the run; `"inferred"` otherwise.
- W4 (availability). The detector is `unavailable` when:
  - The game is not in scope: "Track boundaries not verified for this game".
  - The track has no boundaries: "Track boundaries unavailable".
  - The lap's median distance from the corridor exceeds 8 m: "Track boundaries do not align with this lap".
  - Otherwise it is `checked` or `finding`.
- W5: frames within 6 m of the boundary's pit lane, and Kunos frames whose `acc.pitStatus` is not `"out"`, never produce findings.

## Tasks

1. `track-excursions.ts` implementing W1, with a per-frame `Uint8Array` result to avoid per-frame allocation.
2. `TrackBoundaryReference` (`source: "track-data" | "unavailable"`, `reason`), mirroring `RacingLineReference`. Resolve it in `resolveLapAnalysisContext` from `getTrackBoundariesById` for the in-scope games.
3. Detector `track-limits.ts` implementing W2–W5, plus its slot in `scan.ts`.
4. Bump `STATIC_LAP_ANALYSIS_VERSION`; existing rows recompute through the lazy/backfill path.
5. Driver-profile id; README line; `UNRELEASED.md` Features bullet.

## Edge cases

| Case | Handling | Criteria |
| --- | --- | --- |
| Two wheels over the kerb at an apex | `info` finding, not a track-limit warning | A2 |
| All four wheels out (cut, run-wide) | `warning`, native evidence when the game invalidated the lap there | A1 |
| Excursion straddling the start/finish line | Run split at the lap boundary; each lap reports its part | A4 |
| Pit entry/exit crossing the edge line | Suppressed by W5 | A5 |
| Hairpin where the nearest centre jumps sections | Full rescan on hint jump (W1) | A6 |
| Boundaries misaligned with telemetry | `unavailable` per W4, no findings | A3 |
| Game without verified boundaries | `unavailable` per W4 | A3 |
| Spins (yaw far from direction of travel) | Geometry uses yaw, not velocity, so wheel positions stay correct | A1 |

## Acceptance criteria

- A1: seeded AC Evo laps 9 and 10 each produce a `warning` finding with an excursion that contains the native invalid frame (205, 361) and `evidenceSource: "native"`.
- A2: clean seeded ACC laps 1 and 2 and FM laps 2 and 3 have no `warning` findings; the detector reports `checked` or `info` only.
- A3: a seeded F1 or iRacing lap reports the detector `unavailable` with the W4 reason. Boundaries translated by 50 m do the same for an ACC lap.
- A4: an excursion that spans the lap boundary produces no finding outside each lap's own frames.
- A5: pit-lane frames produce no findings.
- A6: detection costs under 50 ms for a 7,000-frame lap on every bundled ACC/AC Evo/FM track, including the Nordschleife.
- A7: after the version bump, an existing lap's stored insights are recomputed and include the detector's coverage entry.

## Verification

- **E2E:**
  - Backend, through the import pipeline in `packages/game-{acc,ac-evo,fm-2023}/test/e2e/`: replay the seeded fixtures and assert A1, A2 and A5 on the stored insights.
  - Playwright, in `apps/e2e/tests/seeded/analyse/`: on AC Evo lap 9, the insight panel lists **Wheels Off Track** and clicking it seeks to the excursion.
- **Integration:** translated boundaries and an unsupported game (A3); the version-bump recompute (A7).
- **Unit, where E2E is too coarse:** a synthetic corridor for the run split at the lap boundary (A4) and hairpin hint jumps (A6).
- **Timing:** one run over every bundled track for the three games (A6).
- **Gates:** `bun run typecheck`, `bun run lint`, the changed test files, and `bun test packages/tooling-release/test/unit/changelog.test.ts`.

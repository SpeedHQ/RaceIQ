# Race time left contract

Plans: [UI](race-time-left-ui-plan.md), [backend](race-time-left-backend-plan.md). Builds on [live pit estimates](../../packages/shared/racing/live/types.ts) and [timed race strategy](timed-race-strategy-contract.md); those remain authoritative for everything not changed here. Coordinator owns this contract and integration verification.

## Source

Native remaining session time, preserved per [telemetry semantics](../reference/semantics.md):

| Game | Packet field | Unit | Semantic |
|---|---|---|---|
| AC Evo | `acc.acEvo.sessionTimeLeftMs` / `acc.sessionTimeLeftMs` | ms | `timing.session-time-left-ms` |
| ACC | `acc.sessionTimeLeftMs` | ms | `timing.session-time-left-ms` |
| F1 25 | `f1.sessionTimeLeftMs` | ms | `timing.session-time-left-ms` |
| iRacing | `iracing.sessionTimeRemain` | s | `timing.session-time-remain` |
| Forza, others | none | — | unavailable |

Normalized value `raceTimeLeftSeconds`: finite, `> 0`, and `< 604800` (iRacing reports 604800 for unlimited sessions); otherwise `null`. Never fall back to another game's field or to a planned duration.

## Live pit data (`LivePitData`, `packages/shared/racing/live/types.ts`)

New fields, all required in the type and computed every `PitTracker.feed`:

| Field | Type | Meaning |
|---|---|---|
| `raceTimeLeftSeconds` | `number \| null` | Normalized source value above. |
| `raceLapsRemaining` | `number \| null` | Laps still to be started, counting the current lap. |
| `raceLapsRemainingSource` | `"time" \| "laps" \| null` | Which limit produced `raceLapsRemaining`. |
| `fuelToFinish` | `number \| null` | Fuel needed to finish, in the packet's fuel unit (same as `fuelPerLap`). |
| `fuelToAdd` | `number \| null` | `max(0, fuelToFinish − current fuel)`. |
| `pitRequired` | `boolean \| null` | `false` when fuel and tyres both reach the finish; `true` when either does not; `null` when unknown. |

Rules:

- Time limit: `timeLaps = ceil((raceTimeLeftSeconds + currentLapSeconds) / averageLapSeconds)`, where `averageLapSeconds` is the pit tracker's rolling average of clean lap times (≥ 2 laps, same outlier filter as today). A timed race ends with the lap in progress when the clock reaches zero. Unknown average → time limit unavailable.
- Lap limit: when the game reports total laps `> 0`, `lapLaps = totalLaps − currentLapNumber + 1` (min 1).
- `raceLapsRemaining = min` of available limits; `raceLapsRemainingSource` names the smaller (ties → `"laps"`). Neither available → both `null`.
- `fuelToFinish = fuelPerLap × (raceLapsRemaining − currentLapFraction)` where `currentLapFraction ∈ [0, 1)` is lap progress; `null` if `fuelPerLap ≤ 0` or laps unknown.
- `pitRequired`: `true` if `fuelLapsRemaining` (when known) `< raceLapsRemaining − currentLapFraction` or tyre laps to dead (when known) `<` the same; `false` only when every known limit reaches the finish and at least one limit is known; else `null`.
- When `pitRequired === false`, `pitInLaps` and `limitedBy` are `null` (no stop recommended). Otherwise existing behavior is unchanged.

These are estimates; non-leader finishing one lap early is not modelled.

## Timed race plan execution

For an active plan with `raceLength.mode === "time"` and a live `raceLapsRemaining` from `"time"`:

- Live finish lap = `currentLapNumber + raceLapsRemaining − 1`.
- Execution projection, remaining stop laps, fuel to add per stop, and the forecast use the live finish lap and `raceTimeLeftSeconds` instead of the saved `durationSeconds`/`totalLaps`. The final stint absorbs the difference; `remainingStopLaps` keeps every planned stop; `upcomingStopLaps(execution)` skips stops at or after the live finish lap for display, counts and events (saved plan untouched).
- Execution snapshot exposes `liveFinishLap: number | null` (null when the plan is lap-based or no live time-based estimate exists).
- Without a live estimate, existing behavior is unchanged.

## Live telemetry view (client)

`LiveTelemetryView.timing.timeLeftS?: number` from `timing.session-time-left-ms` (÷1000) else `timing.session-time-remain`, same normalization as `raceTimeLeftSeconds`; matches `apps/client/src/lib/overlay-widgets/session.ts`.

## Acceptance criteria

- **A1** Live dashboard shows a "Time left" readout (`h:mm:ss` ≥ 1 h, else `m:ss`) for AC Evo, ACC, F1 and iRacing when the source is valid; hidden when unavailable (Forza, lap-only sessions, ≤ 0, unlimited).
- **A2** `LivePitData` carries the fields above with the rules above, for every game reporting the source.
- **A3** Pit estimate UI shows laps to go (with source), fuel to finish and fuel to add when known, and "No stop needed" when `pitRequired === false`.
- **A4** Timed plan execution follows the live clock (`liveFinishLap`), shown in the live plan panel; lap-based plans unchanged.
- **A5** Edge cases: clock ≤ 0 / missing / 604800 → unavailable; fewer than 2 clean laps → no time-based laps; lap limit smaller than time limit (F1 race) → `"laps"`; tank/tyres reach finish → no stop.

## E2E scenarios

- **E1 (A2, A5)** Backend integration: drive AC Evo packets through the real `LivePipeline` with a known clock and clean laps; assert `LivePitData` values over the run, including clock → 0, missing source and a lap-limited packet.
- **E2 (A4)** Backend integration: active timed plan, live clock shorter/longer than planned; assert `liveFinishLap`, re-anchored `remainingStopLaps`, saved plan unchanged.
- **E3 (A1, A3, A4)** Browser: run the live dashboard against the dev server fed with AC Evo telemetry (dump replay or seeded Playwright path); assert time left visible and ticking, pit estimate shows laps/fuel to finish, Forza dashboard shows no readout; desktop and 390 px.

## Verification outcomes

- E1: pass — `apps/backend/test/integration/live-strategy/race-time-left-pipeline.test.ts`.
- E2: pass — `packages/race-strategy/test/integration/race-plan-execution-live.test.ts` (live clock shorter/longer, stops kept but skipped past the live finish, replacement and adopt carry the live finish).
- E3: partial — Storybook AC Evo dashboard shows `25:12` for a 1 512 000 ms clock at 1365 px and 390 px with no overflow, plus laps to go and fuel to finish; ACC story without a clock hides the readout. Not run against live game telemetry: the repo has no live replay into the dev server and no game was available.

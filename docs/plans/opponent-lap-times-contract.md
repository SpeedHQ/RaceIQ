# Opponent lap times — shared contract

Plans: [backend](opponent-lap-times-backend-plan.md) · [UI](opponent-lap-times-ui-plan.md)

## Outcome

During a live session the driver sees the last and best lap of the car directly ahead and behind
(compared with their own), plus the fastest lap in their class and who set it. The Race Engineer
can call out lap-pace differences to the car ahead/behind.

## Transport

Extends `LiveGapTrendData` (`packages/shared/telemetry/live/gap-trend.ts`), already carried on the
`telemetry-frame` message as `context.gapTrend`. `version` stays `1`; all new fields are additive and
nullable so older consumers keep working.

```ts
export type LapTimeSource = "native" | "derived";

export interface LiveLapPace {
  /** Last completed lap, seconds. Null until one completed timed lap is known. */
  lastLapS: number | null;
  /** Best completed valid lap this session, seconds. Null until known. */
  bestLapS: number | null;
  /** This car's lastLapS minus the player's lastLapS. Negative = this car was faster. Null when either side is null. */
  lastLapDeltaS: number | null;
  /** This car's bestLapS minus the player's bestLapS. Negative = this car is faster. Null when either side is null. */
  bestLapDeltaS: number | null;
  /** "native": game-reported. "derived": timed by RaceIQ from car positions (AC Evo). */
  source: LapTimeSource;
}

export interface LiveFastestLap {
  /** Competitor id as string (same id space as neighbour carId); null when the game has no identity. */
  carId: string | null;
  /** Display name when the game reports one; null otherwise. */
  name: string | null;
  lapS: number;
  /** True when the holder is the player. */
  isPlayer: boolean;
  /** "class": restricted to the player's class (multi-class session). "overall": single-class session or class unknown. */
  scope: "class" | "overall";
  source: LapTimeSource;
}

// Additions:
interface LiveGapTrendNeighbour { /* existing */ pace: LiveLapPace | null; }
interface LiveGapTrendData {
  /* existing */
  /** Player's own last/best lap in the same units; deltas are null fields here. Null when no lap timing source. */
  playerPace: LiveLapPace | null;
  fastestLap: LiveFastestLap | null;
}
```

### Semantics

- `pace`/`playerPace`/`fastestLap` are `null` when the game provides neither native per-car lap times
  nor positions to derive them (FM 2023), or before any qualifying lap exists.
- Native sources: F1 25 (`LapData` + session history best), iRacing (`CarIdxLastLapTime`,
  `CarIdxBestLapTime`, `CarIdxClass`), ACC broadcast (`lastLapTimeMs`, `bestLapTimeMs`, `lastLapValid`),
  LMU scoring, AMS2 if its participant timing exposes per-car lap times. Native values pass through
  unchanged (unit conversion to seconds only). Non-positive / sentinel values ⇒ `null`.
- Derived (AC Evo only): per-slot start/finish crossings from `car_coordinates` projected on the track
  centerline. A derived lap is published only when the whole lap was observed continuously (see edge
  cases). `source: "derived"` is mandatory; UI must label it.
- `bestLapS` excludes laps the game flags invalid (ACC `lastLapValid=false`, iRacing/F1 invalid where
  reported). `lastLapS` shows the last lap regardless of validity.
- Fastest lap scope: player's class when the session has more than one class and class is known
  (iRacing `CarIdxClass`, ACC car-model class, LMU vehicle class); otherwise `"overall"`. Player's own
  lap counts (`isPlayer: true`).
- Neighbour identity follows existing `ahead`/`behind` selection; `pace` belongs to that same car.

### Race Engineer callout

New race event `lap-pace-neighbour` (detector in `packages/live-engineer-core/src/race-events`),
emitted at most once per completed player lap, when `|lastLapDeltaS| >= 0.3` for ahead or behind.
Payload: `{ side: "ahead" | "behind"; deltaS: number; source: LapTimeSource }`. Wording example:
"Car ahead was 0.4 faster that lap." Derived sources must not be described as official timing.

## Edge cases (owners in plans)

| ID | Case | Expected |
|---|---|---|
| E1 | Game without per-car data (FM 2023) | all new fields `null`; UI hidden |
| E2 | Out-lap / first partial lap (AC Evo) | no derived lap until a full crossing-to-crossing lap observed |
| E3 | AC Evo car teleports / returns to pits / jumps > plausible distance | current derived lap discarded |
| E4 | AC Evo slot reassigned (`active_cars` change, car leaves/joins) | slot history reset |
| E5 | Session restart / stream change | all lap histories reset |
| E6 | Invalid lap | counts for `lastLapS`, excluded from `bestLapS` and `fastestLap` |
| E7 | Multi-class session | `fastestLap.scope = "class"`, only player's class |
| E8 | Player has no lap yet | deltas `null`; neighbour lap times still shown |
| E9 | Neighbour changes | `pace` follows the new neighbour id |
| E10 | Sentinel values (0, -1, huge) | `null` |

## Integration acceptance

- IA1: Recording/replay E2E of a native game (F1 25 or ACC fixture) → `context.gapTrend.ahead.pace.lastLapS`
  equals the game-reported last lap of that car; `fastestLap` equals the min valid best lap in scope.
- IA2: AC Evo replay E2E → derived lap times within ±0.05 s of reference for synthetic opponents driven
  around a known centerline; E2–E5 produce no bogus laps.
- IA3: FM 2023 replay → `pace`, `playerPace`, `fastestLap` all `null`.
- IA4: Live dashboard (Playwright) renders ahead/behind/fastest rows from a contract-conforming
  frame, shows "timed by RaceIQ" for `derived`, and hides the panel when all fields are null.
- IA5: Race Engineer emits `lap-pace-neighbour` once per player lap above threshold, never below.

# Race-time strategy contract

Plans: [UI](race-time-strategy-ui-plan.md), [backend](race-time-strategy-backend-plan.md). ADR: [Race plans optimise projected race time](../adr/0022-race-plans-optimise-projected-race-time.md). Vocabulary: [CONTEXT.md](../../CONTEXT.md). Existing identity, evidence, CRUD, ordering and save-lock rules in [race strategies](race-strategy-contract.md) and [timed race strategy](timed-race-strategy-contract.md) remain authoritative. Resource adherence and the adaptive pit window stay as defined in [strategy adherence](strategy-adherence-contract.md); this contract adds stop matching and plan execution beside them and changes none of their rules. The coordinator owns this contract; any change updates both plans before dependent work continues.

## Goals

The planner and the live dashboard choose the best plan for winning, in strict priority order:

1. **Feasible plan**: reaches the finish without fuel, energy, or any tyre crossing its reserve or cliff limit, and without a compound that is invalid for the stint's expected conditions.
2. **Fastest projected race time**, including pit loss for every stop. For timed races, most laps first, then least time.
3. **Compound** as the tie-breaker; on a tie, prefer the more durable compound.

An extra stop wins only when its projected gain exceeds the projection margin.

## Non-goals

Safety car and full-course yellow, traffic and race position, a fuel-weight model beyond the linear term below, tyre warm-up beyond what measured pit-lane loss captures, and DuckDB or any second store. Strategy callouts in Engineer Replay are also out: it rebuilds callouts from recorded telemetry, and strategy events come from plan state, so replayed sessions show strategy events in the event list only.

## Relation to existing behaviour

- **Planner recalculation** (`recalculateRacePlan`, `POST /api/race-plans/:id/recalculate`, `strategy-recalculation.spec.ts`) rebuilds a saved plan from recent sessions' rates. It stays unchanged. The glossary's **recalculated plan** means only the live plan in `RacePlanExecution.recalculated`.
- **Plan `weather`** (`"any" | "dry" | "wet"`) keeps selecting the rate evidence a plan is built from. `expectedConditions` is per stint and drives compound feasibility and pace. A stint without `expectedConditions` defaults from the forecast, else from plan `weather` (`dry` → `dry`, `wet` → `wet`), else `unknown`.
- **Wetness bucket → existing weather category** (`"dry" | "wet" | "unknown"`): `dry` → `dry`; `damp`, `wet`, `very-wet` → `wet`; `unknown` → `unknown`. Existing measurement-segment splitting keeps using the category.

## Shared types

All new types live in `packages/race-strategy/contracts/`. The backend owns them; the UI consumes them.

```ts
type WetnessBucket = "dry" | "damp" | "wet" | "very-wet" | "unknown";

interface LapConditions {          // one per completed lap from release onward
  lapId: number; sessionId: number; gameId: GameId; carId: string; trackId: string; pi: number | null;
  lapSeconds: number; valid: boolean; classification: LapClassification | null;
  compounds: FourWheels<string | null>;          // null where the sim reports none
  wetness: WetnessBucket;
  fuelStart: number | null; fuelEnd: number | null; fuelUnit: "L" | "tankFraction";  // same units as StintSummary
  wearStart: FourWheels<number | null>; wearEnd: FourWheels<number | null>;
  recordedAt: string;                             // ISO
}

interface PaceCell {               // one per compound × wetness bucket
  compound: string | null; wetness: WetnessBucket;
  baseLapSeconds: number;          // fresh tyres, empty tank
  wearSlope: number | null;        // seconds per unit of mean wear fraction
  fuelSlope: number | null;        // seconds per fuel unit; null when not separable from wear
  laps: number;                    // counted laps: weight > 0
  validLaps: number;               // counted laps at weight 1 before recency
  standardError: number;           // standard error of the predicted mean lap, seconds
  confidence: "measured" | "low";  // low when validLaps < 5
}

interface PitTimeModel {
  inLapLossSeconds: number; outLapLossSeconds: number;         // driving loss on each lap, stationary time removed
  laneLossSeconds: number;                                     // = inLapLossSeconds + outLapLossSeconds
  serviceBaseSeconds: number;
  fuelSecondsPerUnit: number; tyreChangeSeconds: number; energySecondsPerFraction: number;
  serviceComposition: "sum" | "max";   // sequential or simultaneous fuel and tyre service
  standardError: number; stops: number;
  source: "measured" | "settings";
}

interface PaceEvidence {
  cells: PaceCell[]; pitTime: PitTimeModel; asOf: string;
  backfill: { pending: number; done: boolean };   // pending excludes laps marked unavailable
}
```

Race plan extensions, all optional so saved plans stay valid:

```ts
RacePlanInput.minPitStops?: number;                            // optional race rule; default 0
RacePlanInput.maxPitStops?: number | null;                     // optional race rule; default null = no limit
RacePlanStintInput.expectedConditions?: WetnessBucket;         // default: see "Relation to existing behaviour"
RacePlan.projection?: PlanProjection | null;
RacePlan.derivedFrom?: { planId: string; sessionId: number; lap: number; reason: OffPlanReason } | null;  // set only on replacement plans

interface PlanProjection {
  raceSeconds: number | null; laps: number; stops: number;
  pitSeconds: number;                                          // total pit loss inside raceSeconds; settings-based on cold start
  marginSeconds: number; confidence: "measured" | "low";
  basis: "race-time" | "fewest-stops";                         // fewest-stops = cold start
}

interface RankedPlan {
  stints: RacePlanStintInput[];                                // expectedConditions always filled
  conditionsSource: ("forecast" | "driver" | "default")[];     // one per stint
  projection: PlanProjection; deltaSeconds: number;
  label: string;                                               // e.g. "2 stops · Soft – Soft – Medium"; compound names as the sim reports them
  tags: ("recommended" | "fastest" | "fewest-stops")[];        // recommended = passed the margin gate; fastest = lowest raw projected time
  stopWindows: { earliest: number; ideal: number; latest: number }[];  // one per stop
  repairAtStop: boolean[];                                       // one per stop: damage repair planned there
}
```

## Lap conditions backfill

New laps write `LapConditions` at completion. Laps recorded before release are backfilled asynchronously in the background, following the existing `backfillSessionStrategies` pattern (`packages/race-strategy/server/strategy-backfill.ts`):

- Resumable and idempotent: a lap with a row is skipped; progress survives restart.
- Low priority: yields between sessions, stops on `shouldStop`, never delays live ingestion or startup.
- Reads each lap's stored raw frames once (`rawByteOffset`/`captureChunkId`/source frames). A lap with no stored frames is marked `unavailable` and never retried until its parser or derivation version changes.
- Newest sessions first, so recent pace (highest weight) lands first.
- Pace evidence is queryable throughout; results improve as rows land. `backfill.pending` counts laps not yet examined; `unavailable` laps are not pending, so it reaches 0.

## Model rules

- **Lap weighting**: valid, non-in/out/pit laps weigh 1. When a cell has fewer than 5 valid laps, invalidated laps (track limits) join at weight 0.3. In-, out- and pit laps never count. A recency half-life of 30 days multiplies every weight. Forza also requires a PI match. A lap counts only when all four wheels report the same compound (or all report none); mixed-compound laps join no cell.
- **Pace fit**: weighted least squares per cell: `lapSeconds = base + wearSlope × meanWearStart + fuelSlope × fuelStart`.
  - Fewer than 8 counted laps, or a wear range under 0.05: fit `base` only; both slopes null.
  - Otherwise fit `wearSlope`. Fit `fuelSlope` as well only when the fuel range is at least 10% of the largest `fuelStart` and the weighted correlation between `meanWearStart` and `fuelStart` is below 0.9 in magnitude. Wear rises as fuel falls within a stint, so the two are usually inseparable; then `fuelSlope` is null and `wearSlope` carries the combined effect.
  - `confidence: "low"` when `validLaps < 5`, independent of which terms were fitted.
- **Live blending**: session share `s = min(1, sessionCleanLaps / 5)` per cell. Session laps are scaled to total weight `s`, history laps to `1 − s`. At 5 clean session laps only session laps count.
- **Pit loss** per stop = pit-lane loss + service time. Every stop in a candidate plan adds its own pit loss to projected race time, computed from that stop's planned service, so a splash of fuel costs less than a full tank with four tyres.
  - **Collected per stop** (`PitStopMeasurement`): the reference lap (median clean lap of the stint before the stop; the pace cell's prediction when that stint has fewer than 3 clean laps), in-lap and out-lap seconds, **in-lap loss** = in-lap − reference, **out-lap loss** = out-lap − reference, stationary seconds, and which of the two laps contains the stationary time (it depends on where the pit box sits relative to the start/finish line). Total pit loss = in-lap loss + out-lap loss. A stop whose out-lap never completes (race end, session quit) stores no measurement.
  - **Pit-lane loss** = total pit loss − stationary seconds, split into in-lap driving loss and out-lap driving loss (the lap holding the box has stationary time removed). Both are kept per stop and modelled as medians over past stops on the same car and track. Out-lap loss is kept separately for stops with and without a tyre change, because fresh cold tyres cost time the pace model does not see. The pace model does not add any of this again, and in- and out-laps never enter pace cells.
  - **Service time** = time stationary in the stop window = `serviceBaseSeconds` + fuel term (`fuelSecondsPerUnit × fuel added`) combined with tyre term (`tyreChangeSeconds` when any tyre is changed) + `energySecondsPerFraction × energy added`. Sims service fuel and tyres either one after the other or at once, so both `sum` and `max` of the fuel and tyre terms are fitted and the lower-residual one is kept as `serviceComposition`. It needs at least 2 stops with both services and 1 with only one; until then `sum`, the slower and safer assumption.
  - Each term is fitted only when measured stops vary it (3+ stops with different fuel added for the fuel term; one stop with and one without a tyre change for the tyre term). An unfitted term takes its settings value, and `source` stays `"measured"` only when lane loss and every term the plan uses are measured.
  - With fewer than 2 measured stops, all values come from settings and `source: "settings"`. Pit-time standard error is then 25% of the settings pit loss, so the margin gate stays wary of an extra stop priced on a guess.
  - **Timed races**: pit loss is spent from the race clock. Laps completed = laps that fit in duration − total pit loss, so a plan with more stops can lose a lap.
  - F1 has no fuel term. A stop with no planned service is not a stop and is never generated.
- **Wetness bucket**: F1 weather type and rain %, ACC rain intensity and grip, iRacing TrackWetness, LMU rain intensity. Forza and AC Evo always report `unknown`.
- **Feasibility**: the existing reserve and cliff limits, plus compound class against expected conditions: a dry compound in `wet`/`very-wet` and a wet compound in `dry` are infeasible. `damp` and `unknown` allow every compound; learned pace picks the crossover.
- **Rules**: `minPitStops ≤ stops ≤ maxPitStops`, each bound applied only when set. F1: no refuelling. F1 two-compound rule (at least two distinct dry compounds unless any stint runs inters or wets) applies only when `minPitStops ≥ 1`; a short F1 race with no required stop may run one compound to the flag.
- **Pit stop limits**: both are optional per plan. `minPitStops > maxPitStops` is rejected with 400 on save and optimize. The optimiser's stop-count range is clipped to the limits; when the fewest stops fuel and tyres allow is above `maxPitStops`, optimize returns 422 and names the limit as the cause. The limits are hard rules, not preferences: the margin gate never overrides them. Live, stops already made count towards both limits, for recalculated and replacement plans alike. A drive-through without service does not count.
- **Limit already broken live**: when the driver has made more stops than `maxPitStops`, or cannot finish within it, the replacement plan uses the fewest further stops and the execution state carries `stopLimitExceeded: true`. `minPitStops` cannot be broken before the flag: the plan keeps the missing stops scheduled.
- **F1 default for `minPitStops`**: with a live session, 1 when the game reports a pit window (`pitStopWindowIdealLap > 0`), else 0. With no live session, 0 for races of 5 laps or fewer, else 1. The driver can always override it.
- **Compound fits the distance**: stop counts start at 0 whenever fuel, tyre limit and `minPitStops` allow the full distance in one stint. A stint is never longer than its compound's tyre-limit laps. So a race short enough for the fastest compound to last is recommended on that compound with no stop, and a compound that cannot last is offered only with the stops it needs. Nothing special-cases "short race": it falls out of projected time plus the tyre limit.
- **Beyond measured tyre age**: a cell measured up to stint age A is trusted to A + 20% (at least A + 2 laps). A longer stint on that compound is still allowed up to the tyre limit, but each lap past that point adds the cell's standard error again to the plan margin and the option is at best `confidence: "low"`, so an untested long run never beats a measured strategy on a thin margin.
- **Margin** of a plan = pit-time standard error × stops + Σ cell standard error × stint laps. Errors are summed as fully correlated, which is deliberately conservative.
- **Margin gate**, one rule everywhere: a challenger replaces an incumbent only when it is faster by more than `max(challenger margin, incumbent margin)`. In the planner the incumbent is the fastest plan with fewer stops. Live, while the driver is on plan, the incumbent is the running plan (re-anchored if a stop was a lap off). The gate does not apply to replacement plans: an off-plan or infeasible running plan is replaced by the best feasible plan outright.
- **Live hysteresis**: once a recalculated plan is active it stays active until it is no longer faster than the re-anchored plan (gain ≤ 0) or becomes infeasible. It enters only through the margin gate.
- **Cold start**: a compound without a pace cell for a stint's expected conditions is excluded from candidates. Only when no candidate compound has a cell does the result use `basis: "fewest-stops"`, which is today's `generateRacePlanStints` plus pit time from settings, with `raceSeconds: null` and `confidence: "low"`. The fallback never invents a pace.

## Optimiser

`optimizeRacePlan(input, evidence, thresholds, forecast?, fromLap?, state?) → RankedPlan[]` is a pure function in `contracts/`. It enumerates stop counts from `max(minPitStops, minimum feasible)` to minimum + 3, compound sequences drawn from cells valid for each stint's expected conditions, tyre change or keep per stop, and stint lengths (dynamic programming over laps), with fuel per stint = need + reserve. `fromLap`/`state` (current fuel, wear, compounds, lap) make it usable for live recalculation.

It returns **strategy options**, the way an F1 strategy preview does: up to 4 plans that differ in pit strategy, not in a lap here or there.

- A **strategy** is a stop count plus the set of compounds used (how many stints on each). Orderings of the same compounds are one strategy; only its fastest ordering is returned, softer compound first on a tie. In sims with one compound, or none reported, strategies differ by stop count only.
- For each strategy only its fastest feasible plan is kept. Options are the 4 fastest strategies. If all 4 have the same stop count and a strategy with another stop count is feasible, the fastest such strategy replaces the 4th, so the driver always sees a different number of stops when one exists.
- The first option is `recommended`: the winner under the margin gate. The rest follow by projected time. `fastest` marks the lowest raw time, which is a different option when its gain is inside the margin. `fewest-stops` marks the option with the fewest stops.
- `stopWindows`: for each stop, the laps on which that stop can be made, others unchanged, while the plan stays feasible and costs at most 1.0 s more than at `ideal`.
- Live recalculation and replacement plans use the `recommended` option.

`forecast` is `{ minutesFromNow: number; wetness: WetnessBucket }[]`, always in minutes. The optimiser, not the UI, maps samples onto stints using projected lap times: a stint takes the wettest bucket forecast during it. A stint whose `expectedConditions` the driver set keeps it (`conditionsSource: "driver"`); otherwise forecast (`"forecast"`), otherwise the default (`"default"`).

Runtime budget: under 50 ms for 100 laps and 4 compounds (C14).

## Live plan execution

The backend publishes the execution state for the active session plan:

```ts
type TyreVerdict = {
  change: "match" | "off-plan" | "not-checked";       // changed vs the plan's changeTires for that wheel; not-checked when tyresChanged is null
  compound: "match" | "off-plan" | "not-checked";     // not-checked when the sim reports no compound
};
interface PitStopRecord {
  ordinal: number; lap: number;
  planStintIndex: number;          // plan stint running after this stop; an extra stop keeps the last stint's index
  service: { fuelAdded: number | null; tyresChanged: FourWheels<boolean | null>; energyAdded: number | null };
  fittedCompounds: FourWheels<string | null>;
  tyreVerdict: FourWheels<TyreVerdict>;
  plannedLap: number | null;                                     // null for an extra stop beyond the plan
  measured: PitStopMeasurement | null;                            // filled when the out-lap completes
}
interface PitLaneEntry {                                         // every pit-lane entry, serviced or not
  lap: number;
  kind: "pit-stop" | "drive-through" | "stop-go";                // drive-through: never stationary, no service; stop-go: stationary, no service
  stationarySeconds: number;
  lossSeconds: number | null;                                    // in-lap + out-lap loss vs reference lap, once the following lap completes
  stopOrdinal: number | null;                                    // PitStopRecord.ordinal when kind = "pit-stop"
}
interface RacePlanExecution {
  sessionId: number;
  planId: string;                  // plan the session is running now: the original or its replacement
  originalPlanId: string;
  replacement: { planId: string; lap: number; reason: OffPlanReason } | null;   // latest off-plan event that produced or updated the replacement plan
  planUpdatedAt: string;           // RacePlan.updatedAt this state was computed against
  executionRevision: number;       // starts at 1, +1 on every published change to this state
  currentPlanStintIndex: number;
  stops: PitStopRecord[];
  active: "planned" | "re-anchored" | "recalculated";
  activeFeasible: boolean;         // false only when the running plan is infeasible and no feasible replacement exists
  stopLimitExceeded: boolean;      // stops made, plus stops still needed to finish, exceed maxPitStops
  pitLaneEntries: PitLaneEntry[];
  damage: DamageState | null;      // null when the sim reports no damage channel
  remainingStopLaps: number[];
  recalculated: RankedPlan | null;           // present while active = "recalculated"
  boxSuggestion: { lap: number; gainSeconds: number } | null;
}
type OffPlanReason = "early-stop" | "late-stop" | "skipped-stop" | "extra-stop" | "tyres" | "infeasible";
interface PitStopMeasurement {
  referenceLapSeconds: number; inLapSeconds: number; outLapSeconds: number;
  inLapLossSeconds: number; outLapLossSeconds: number;         // each lap minus reference, stationary time included
  stationarySeconds: number; stationaryIn: "in-lap" | "out-lap";
  totalLossSeconds: number;                                    // inLapLossSeconds + outLapLossSeconds
  referenceSource: "stint-median" | "pace-model";
}
interface DamageState {
  damaged: boolean;                                              // any native damage channel above zero
  sinceLap: number | null;
  channels: Record<string, number>;                              // the sim's own damage channels, unmerged and unrenamed
  status: "none" | "measuring" | "measured";
  costSecondsPerLap: number | null;                              // null until measured
  costStandardError: number | null;
  lapsMeasured: number;
  costToFlagSeconds: number | null;                              // costSecondsPerLap × laps left, if never repaired
  repairSeconds: number | null;                                  // extra stationary time to repair
  repairSource: "sim" | "measured" | "settings" | null;
  advice: "carry" | "repair-at-next-stop" | "box-to-repair" | null;
}
interface RaceStrategySnapshot {                                 // everything the strategy knows about a session, in one object
  sessionId: number; generatedAt: string; lap: number;
  revision: number;                                              // +1 on every published change; clients drop anything older than what they hold
  current: { fuel: number | null; wear: FourWheels<number | null>; fittedCompounds: FourWheels<string | null>;
             tyreAgeLaps: FourWheels<number | null>; wetness: WetnessBucket };
  plan: RacePlan | null;                                         // the plan the session runs, if any
  execution: RacePlanExecution | null;                           // null without a plan
  options: RankedPlan[];                                         // strategy options from the current state
  limits: { minPitStops: number; maxPitStops: number | null; stopsMade: number };
  pitStops: PitStopRecord[];                                     // with per-wheel tyresChanged and PitStopMeasurement
  pitLaneEntries: PitLaneEntry[];                                // pit stops, drive-throughs, stop-gos
  damage: DamageState | null;
  paceEvidence: PaceEvidence;                                    // includes the pit-time model with in-lap and out-lap loss
  events: StrategyEvent[];                                       // whole session, oldest first
}
type StrategyEventType =
  | "pit-stop" | "drive-through" | "stop-go"
  | "off-plan" | "replacement-plan-created" | "replacement-plan-updated" | "no-feasible-plan"
  | "faster-plan-offered" | "faster-plan-withdrawn" | "box-suggestion" | "plan-adopted" | "plan-switched"
  | "stop-limit-exceeded"
  | "damage-detected" | "damage-measured" | "repair-advice" | "damage-repaired"
  | "conditions-changed" | "forecast-changed";
interface StrategyEvent {                                         // stored record; same eventKey, severity and payload as the trigger event sent to the race engineer
  id: number;                                                    // increases within a session; stable across restarts
  sessionId: number; lap: number; at: string;
  eventKey: StrategyEventType;
  severity: "critical" | "warning" | "info";                     // RaceEngineerTriggerDraftV1 severity
  payload: Record<string, string | number | boolean | null>;     // values only, no display text
}
```

- Every pit-lane entry is classified from what happened in the lane, not from where the car went:
  - **Pit stop**: service was done — fuel added, at least one tyre changed, or energy refilled. Service events in one pit-lane entry coalesce into one stop (existing `SameService`).
  - **Drive-through**: the car never stood still and nothing was serviced. **Stop-go**: the car stood still and nothing was serviced. Both are penalty passes, not pit stops.
  - Where the sim reports a served penalty, that report decides the kind; otherwise the service evidence above does.
- A drive-through or stop-go is recorded in `pitLaneEntries` with its lost time and shown to the driver, and nothing else: it is not a `PitStopRecord`, does not advance the plan stint, does not count towards `minPitStops`/`maxPitStops`, is never off plan, creates no plan, and its time never enters the pit-time model. Its in-lap and out-lap are excluded from pace cells.
- **Tyre change detection**, per wheel, at every pit stop (`service.tyresChanged`):
  - `true` when the wheel's wear dropped by 0.005 or more across the stop, its compound changed, or the sim's tyre age or tyre-set id reset.
  - `false` when none of those happened and the wheel's wear before the stop was 0.005 or more.
  - `null` (cannot tell) when wear before the stop was below 0.005 and no other signal exists, or the sim reports no wear. `null` gives `change: "not-checked"` and never makes the stop off plan.
  - A wheel that was not changed keeps its tyre age into the next stint: projection, recalculation and replacement plans continue its degradation instead of resetting it. A fuel-only stop is a pit stop with all four `false`.
- Stops match the plan in order. `currentPlanStintIndex` never advances on lap number alone.
- **On plan**: a stop within 1 lap of its planned stop lap with matching tyres. If the lap differs, `remainingStopLaps` are re-anchored: planned stint lengths are kept from the actual lap, and the final stint absorbs the difference. No new plan is made.
- **Off plan**, any of: a stop more than 1 lap from its planned stop lap (`early-stop`, `late-stop`); the lap after a planned stop lap completed with no stop (`skipped-stop`); a stop after the last planned one (`extra-stop`); any wheel's `change` or `compound` verdict `off-plan` (`tyres`); or the running plan no longer feasible from the current state, for example after rain or short fuelling (`infeasible`).
- **Replacement plan**: an off-plan event creates a new plan on the spot, in the same processing step as the lap or stop that revealed it:
  - The optimiser runs from the current state (lap, fuel, wear, fitted compounds, conditions, forecast) and its best feasible plan is taken without the margin gate. With no pace cells it uses the fewest-stops fallback from the current state.
  - When the fitted compound has no pace cell for the current weather category, its cell comes from the session's own clean laps on that compound (2 or more), else it is borrowed from the cell with the most laps in the same weather category at `low` confidence. With no cell in that weather category the optimiser's other fallbacks apply unchanged.
  - It is saved as a new race plan: a copy of the original whose driven stints hold the actual stop laps and service and whose remaining stints come from the optimiser, named after the original with a live marker, with `derivedFrom: { planId, sessionId, lap, reason }` and its `projection`. The original plan is never modified.
  - It becomes the session's plan at once: `planId` points to it, `active: "planned"`, `stops` and `currentPlanStintIndex` carry over, `executionRevision` increments.
  - One replacement plan per session. A later off-plan event rewrites that same plan and updates `replacement`; it never creates a third plan.
  - If no feasible plan exists, none is created: `activeFeasible: false`, the running plan stays, and creation is retried after each lap.
  - The driver can return to the original through the existing plan picker. The event that caused the replacement does not fire again; a new off-plan event does.
- After each persisted lap and each stop, the optimiser runs from the current state. While the driver is on plan its result is only offered, under the margin gate and hysteresis above, as `recalculated`; `boxSuggestion` is set when the recalculated plan's next stop is earlier than the running plan's. An off-plan event instead creates a replacement plan as described above. A wetness-bucket change or a new forecast also triggers a run.
- Live recalculation runs off the ingest path, after the lap is saved. Runs coalesce to the latest lap. Pace evidence is cached per game, car, track and PI and invalidated when a `LapConditions` row for that key is written.
- A saved race plan the driver authored never changes without an explicit adopt. Adopt applies to the plan the session is running, original or replacement.
- **Adopt** rewrites the saved plan: stints already driven are set to the actual stop laps and service, remaining stints become `recalculated.stints`, `projection` is stored, and `updatedAt` changes. Execution keeps `stops` and `currentPlanStintIndex`, sets `active: "planned"`, `recalculated: null`, the new `planUpdatedAt`, and increments `executionRevision`.

## Endpoints and messages

All endpoints use Hono RPC with `X-Game-Id`; errors follow the race strategies contract.

| Operation | Request | Response |
|---|---|---|
| `GET /api/race-strategy/pace-evidence?carId&trackId&pi` | query | `PaceEvidence` (empty `cells`, settings pit time on cold start) |
| `POST /api/race-plans/optimize` | `{ input: RacePlanInput; sessionId?: number }` | `{ plans: RankedPlan[]; forecastSource: "game" \| "none" }`; 422 if no feasible plan |
| `GET /api/sessions/:id/race-plan-execution` | — | `RacePlanExecution \| null` |
| `POST /api/race-plans/:id/adopt-recalculated` | `{ sessionId, executionRevision, planUpdatedAt }` | saved `RacePlan`; 409 if `executionRevision` or `planUpdatedAt` is not current |

`sessionId` on optimize names the live session whose forecast and session laps apply. Without it, or when the sim gives no forecast, `forecastSource: "none"` and stints use driver values or the default. There is no separate forecast endpoint: the forecast reaches the UI only as `conditionsSource` on ranked plans.

Forecast sources: LMU REST race forecast, the F1 session forecast samples, and ACC's 10/30-minute rain forecast. F1 and ACC forecast parsing is new capture work; recordings made before it carry no forecast and yield `"none"`. iRacing, Forza and AC Evo have no forecast.

WebSocket, live racing: `{ type: "race-strategy-snapshot", snapshot: RaceStrategySnapshot }`. The server computes everything and pushes the whole snapshot; the client renders it and does not refetch.

- **Server computes, client renders**: during a live session every plan value (execution state, recalculated plan, replacement plan, strategy options from the current state, box suggestion, pit and damage numbers) is computed on the server. The client runs no optimiser, projection or stop matching for live racing.
- **Push on change, not per packet**: one message when the snapshot changes (lap saved, pit-lane entry, off-plan event, wetness change, new forecast, damage update, adopt, plan switch), coalesced to the latest. It is separate from the 30 Hz telemetry broadcast and never delays it (Q11).
- **Connect and reconnect**: a client that connects mid-session is sent the current snapshot at once. `revision` orders messages; a client ignores a snapshot older than the one it holds.
- **Outside live racing, HTTP**: planning away from a race (Generate in the planner, pace evidence, saving) is request and response over HTTP, still computed on the server: the client never runs the optimiser or a projection anywhere. Actions the driver starts during a race (Adopt, picking a plan) are HTTP calls too; their effect on a live session then arrives over the WebSocket like any other change. The snapshot route serves finished sessions and the agent tool.
- This replaces the notify-and-refetch pattern of `strategy-updated` for race-plan state only; that message is unchanged for its existing uses.

Settings gain pit-time fallbacks `pitLaneLossSeconds`, `pitServiceBaseSeconds`, `pitFuelSecondsPerUnit`, `pitTyreChangeSeconds`, `pitEnergySecondsPerFraction`.

## Damage

- **Source**: the sim's own damage channels (F1, ACC, AC Evo, AMS2 and LMU report them). Forza and iRacing report none: `damage: null`, and nothing is inferred from slow laps alone. Channels are kept as the sim names them, per the telemetry semantic rules.
- **Cost per lap**, measured, not looked up: the median over clean laps since the damage of (lap time − the pace model's expected lap for that compound, tyre age, fuel and conditions). It needs 2 clean laps: until then `status: "measuring"` and no cost is used. A change in any damage channel restarts the measurement. A repair that returns every channel to zero clears it.
- **Projection**: the remaining race adds `costSecondsPerLap` to every lap until the damage is repaired. `costStandardError × laps` joins the plan margin.
- **Repair**: a pit stop may include a repair (`repairAtStop`), costing `repairSeconds` on top of that stop's pit loss. Source in order: the sim's reported repair time, measured repairs at this car and track, the settings value. With no source the cost is shown and no repair is advised.
- **Advice**: the optimiser compares carrying the damage, repairing at the next planned stop, and stopping earlier to repair. `repair-at-next-stop` when the laps left after that stop × cost exceed the repair time. `box-to-repair` only when stopping earlier wins through the margin gate. Otherwise `carry`. Damage is not an off-plan event: it produces a recalculated plan to adopt, never a replacement plan.
- **Evidence hygiene**: laps driven with damage are flagged in `LapConditions` and excluded from pace cells, so damage never slows the learned pace.

## Published strategy state

Every value the strategy measures or decides is published in one `RaceStrategySnapshot`, so a consumer that did not compute it, the race engineer agent first of all, sees the same numbers as the UI.

- **Same object, three ways**: pushed over the WebSocket during live racing (`race-strategy-snapshot`, above); `GET /api/race-strategy/snapshot?sessionId=` for finished sessions and non-UI consumers; and a read-only agent tool `get_race_strategy_snapshot` that returns the route's payload unchanged. No consumer recomputes a value.
- **Works without a plan**: pit stops, pit-lane entries, in-lap and out-lap loss, tyre changes, damage cost and pace evidence are filled for any race session; `plan` and `execution` are null.
- **Rule for later work**: a new strategy value is added to the snapshot in the same change that introduces it. The UI may show less than the snapshot, never something that is not in it.
- Wiring the race engineer's behaviour (what it says, when it speaks) is out of scope here; only the data and the tool are.

## Strategy events

**Strategy events come from the race planner; the race engineer only listens.** The race planner engine (`packages/race-strategy`) is the sole source of strategy events: it detects, stores and publishes them on its own feed. The Race Engineer trigger and callout engine ([`docs/architecture/live-voice-engine.md`](../architecture/live-voice-engine.md)) is one consumer of that feed. The separation is strict: `packages/race-strategy` never imports, names or shapes race engineer types, and the race engineer never computes, re-detects or stores strategy facts. The only code that knows both sides is a one-way adapter owned by the race engineer side. This work adds no speech route or voice setting.

What that system already provides, and this work uses unchanged:

- **Trigger events**: `RaceEngineerTriggerEventV1` (`family`, `eventKey`, `severity`, `payload`, session, timeline and sequence), grouped in a `RaceEngineerTriggerBatchV1` and taken by `LiveEngineerVoiceEngine.consume`.
- **Callouts**: the engine renders an event to a `live-engineer-callout` WebSocket message (text) and a `live-engineer-voice-line` (clip ids), with priority, expiry, de-duplication and a queue. The browser's radio dock shows the text and plays the clips from the installed `qwen-v3` voice pack; the driver's existing voice settings apply.
- **Voice**: clips are generated ahead of time with the pinned Qwen3-TTS model and shipped in the voice pack. Nothing is synthesised while racing.

How strategy plugs in:

- **The planner publishes every strategy event; the engineer subscribes.** Each strategy event below, without exception, is stored, then published in stored order on the race planner's strategy event feed (`StrategyEvent` values, see Shared types). The feed knows nothing about its subscribers. A race engineer adapter, owned and wired outside `packages/race-strategy`, subscribes and maps each event to a trigger event with `family: "Strategy"` and the `eventKey`, `severity` and `payload` of the stored record, in the same order. Strategy filters nothing, renders no text, picks no clips and does not talk to the browser.
- **Consumers pick what they want.** The feed carries everything; each consumer chooses. The callout renderer speaks only keys it has a line for, so an event with no line is silent. The event list picks the strategy events to show. Agents read them all. This work adds exactly one line, as the test of the path: `replacement-plan-created` → "New plan created." (below). Lines for other keys are the race engineer's to add later, with no change to strategy.
- **No double callouts**: the engine's own pit, damage and conditions detectors keep their lines. Strategy's events about the same facts (`pit-stop`, `damage-detected`, `conditions-changed`) are on the feed under their own keys and have no line, so nothing is said twice.
- **Works without the engine.** The engine is kept out of production builds on that branch. Where it is absent or the voice pack is not installed, strategy behaves identically and only the callout is missing.

Every change the strategy makes or notices during a race is recorded:


| Event | When | Key data |
|---|---|---|
| `pit-stop` | A pit stop is recorded | lap, planned lap, fuel added, tyres changed per wheel; lap-loss numbers added when the out-lap completes |
| `drive-through`, `stop-go` | A penalty pass is recorded | lap, lost time |
| `off-plan` | The driver goes off plan | reason (`OffPlanReason`) |
| `replacement-plan-created`, `replacement-plan-updated` | A replacement plan is created or rewritten | plan id, reason, remaining stop laps, projected finish |
| `no-feasible-plan` | Off plan and nothing feasible | reason |
| `faster-plan-offered`, `faster-plan-withdrawn` | A recalculated plan enters or leaves through the margin gate | gain, stop laps |
| `box-suggestion` | A suggested box lap appears or moves | lap, gain |
| `plan-adopted`, `plan-switched` | The driver adopts a plan or picks another | plan id |
| `stop-limit-exceeded` | Maximum pit stops can no longer be kept | stops made, maximum |
| `damage-detected`, `damage-measured`, `repair-advice`, `damage-repaired` | Damage appears, gets a cost, gets advice, is repaired | channels, cost per lap, cost to the flag, repair time, advice |
| `conditions-changed`, `forecast-changed` | Wetness bucket or forecast changes | from, to |

- **One event per fact**: events are append-only, stored per session, and keyed so that a restart, a replay or backfill of the same session produces the same list with no duplicates. An event is never edited, except `pit-stop` gaining its lap-loss numbers. Only a newly stored event is sent to the engine, so a restart never repeats a callout.
- **Same step as the cause**: a strategy event is stored in the same transaction as the state change it describes, and the snapshot of that revision already lists it; state never changes without its event.
- **Shown to the driver** two ways: the stored list on the live card and in session review (from the snapshot), and the radio dock callout for keys the engine has a line for.
- **Read by agents** from the snapshot (`events`), through `get_race_strategy_snapshot`.
- Recorded with or without a plan: pit-lane, damage and conditions events need no plan.

### New plan callout

The one callout built here, to prove the path from a strategy change to the driver's ears.

- **Trigger**: `replacement-plan-created`, severity `warning`, payload `{ reason, nextStopLap, projectedFinishSeconds }`.
- **Line**: text "New plan created." (message key `live_engineer_replacement-plan-created` per the renderer's rule), clip `race-engineer.replacement-plan-created`, added to the engine's line catalogue and generated with the branch's pinned Qwen3-TTS model, voice and seed through its generation script; the audio catalogue version is bumped.
- **Delivery**: de-duplicated by the stored event id; the engine's queue applies as for any other line. Strategy sends the event the moment the plan is created and never delays it, and the line is not held for pit exit.
- **Tuning is not fixed here**: priority, expiry, cooldown and exact timing are the engine's settings and can be adjusted later without changing this contract. What this work fixes is the path: stored event → `Strategy` trigger event → engine → callout and voice line → radio dock.
- `replacement-plan-updated` has no line and is silent.

## Delivery milestones

The work ships in three milestones. Each is usable on its own, passes its own criteria and E2E scenarios before the next starts, and both plans follow the same split.

| Milestone | Outcome | Criteria | Backend phases |
|---|---|---|---|
| M1 — Planner | Lap conditions captured and backfilled; pace, pit-time and forecast models; planner returns strategy options with total race time, compound choice for the distance, and minimum and maximum pit stops | C1–C6, C12–C14, C18 (planner part) | P0, P1, P2 |
| M2 — Live race | Live execution, on plan and off plan, replacement plans, pit lap-loss data, pit-lane entries and tyre changes, limits live, strategy snapshot pushed over the WebSocket | C7–C11, C15–C17, C18 (live part), C19, C21, C22 | P3, P5 (pit-lane entries, published state) |
| M3 — Damage and events | Damage cost and repair advice; strategy events stored, listed and published on the planner's feed, which the race engineer subscribes to; new plan callout | C20, C23–C25 | P5 (damage, events, trigger source, new plan line) |

- M3's event work needs the race engineer branch merged (or is built on it). M1 and M2 do not depend on it.
- The v97 migration ships in M1 and v98 in M2; M3's tables (`race_strategy_events`) move to a new v99 migration, since a released migration is never edited.
- Docs (P4) and release notes are updated at the end of each milestone for what that milestone ships.

## Open decisions

Picked to keep the plan moving; each is a default until the driver-facing owner confirms it. Changing one updates the listed cases.

| # | Decision | Current pick | Cases affected |
|---|---|---|---|
| D1 | How far from the planned lap a stop still counts as on plan | ±1 lap | C7, L1–L4, E4 |
| D2 | Replacement plans per session | One, rewritten on later off-plan events | C16, E18 |
| D3 | Strategy options shown | Up to 4; pit window is laps within 1.0 s of ideal; compound orderings merged | C4, S1, S9 |
| D4 | F1 default minimum pit stops | 1 when the sim reports a pit window, else 0; with no live session, 0 for races of 5 laps or fewer, else 1 | C6, S10–S12 |
| D5 | Trust in tyre wear beyond the oldest measured tyre | 20% past it (at least 2 laps), with low confidence | C6, S10–S11 |
| D6 | Clean laps needed before damage has a cost | 2 | C20, L17, Q18 |
| D7 | Where the event list and agents read strategy events | The strategy snapshot (stored), not the engine feed, which keeps no history | C23, E26 |
| D8 | New plan callout availability | Development builds only, while the race engineer is kept out of production builds | C25, E28 |

## Checks before implementation

Assumptions the plan rests on that have not been confirmed against code or the sims. Each is checked at the start of the milestone that needs it; a failed check changes the plan before code is written.

| # | Assumption | Milestone | If false |
|---|---|---|---|
| V1 | F1 `pitStopWindowIdealLap` of 0 means no stop is required | M1 | Failed at first (decoder read offsets 645/646); fixed to 653/654, after which D4 applies as written |
| V2 | Which sims report a repair time | M3 | Those that do not use the measured or settings source; advice is `null` with neither |
| V3 | The race engineer renderer returns nothing for an event key with no line | M3 | Make it so, with a renderer test over every strategy event key |
| V4 | The engine's pit context check does not block `Strategy` trigger events | M3 | Exempt `replacement-plan-created` in the engine |
| V5 | The race engineer branch adds no database migration above v96 (its list ended at v91 when checked) | M1 | Renumber v97–v99 after its last migration |
| V6 | A penalty served during a normal pit stop cannot be told apart from a slow stop | M2 | If a sim reports it, record the penalty time separately |

## Acceptance criteria

| ID | Observable result |
|---|---|
| C1 | Completing a lap persists one `LapConditions` row with compound (or null), wetness, fuel and wear at start and end. |
| C2 | Pace evidence for a car and track returns cells per compound × bucket with recency-weighted fits. Valid laps dominate; invalidated laps are used only below 5 valid laps. |
| C3 | Pit-time model comes from measured stops (`measured`) or settings (`settings`). |
| C4 | The optimiser returns up to 4 strategy options that differ in stop count or compounds, each the fastest plan of its strategy, with label, tags and a pit window per stop. The recommended option is first. An extra stop is recommended only through the margin gate. |
| C5 | With no measured candidate compound the result is `basis: "fewest-stops"` with `confidence: "low"`. A compound without a cell is not proposed while another has one. |
| C6 | Infeasible compounds for expected conditions are never proposed. `minPitStops` holds; the F1 two-compound rule holds when a stop is required. No stint exceeds its compound's tyre limit. A race the fastest compound can finish without a stop is recommended on that compound with no stop. |
| C7 | A stop within 1 lap of plan re-anchors remaining stops and creates no plan. A drive-through or stop-go changes nothing in the plan. Coalesced service is one stop. |
| C8 | Per-wheel tyre verdict: `change` is `off-plan` on a mismatch with the plan and `not-checked` when the change cannot be told; `compound` is `not-checked` in Forza and AC Evo. |
| C9 | While the driver is on plan, a recalculated plan is offered only through the margin gate, stays until its gain is gone, and changes nothing until adopted. A box suggestion appears when it pits earlier. |
| C10 | Adopt rewrites the saved plan and advances `executionRevision`. A stale `executionRevision` or `planUpdatedAt` returns 409. |
| C11 | Execution state survives a server restart and is shown in session review. |
| C12 | Expected conditions come from the game forecast where available, otherwise from the driver, and feed feasibility and pace. |
| C13 | Background backfill fills `LapConditions` for past laps with stored frames, newest first, resumes after restart, and never blocks live telemetry. |
| C14 | `optimizeRacePlan` finishes within 50 ms for 100 laps and 4 compounds. |
| C15 | An off-plan event (early, late, skipped or extra stop, off-plan tyres, infeasible plan) creates a replacement plan on the spot, saved as a new plan and made the session's plan; the original is unchanged. |
| C16 | A session has at most one replacement plan; later off-plan events rewrite it. With no feasible plan none is created and the card says so. The driver can switch back to the original. |
| C17 | Every pit stop with a completed out-lap stores reference lap, in-lap loss, out-lap loss, stationary time and total pit loss, shown in session review and used by the pit-time model. |
| C18 | Optional minimum and maximum pit stops on a plan bound every option, recalculated plan and replacement plan, counting stops already made. Min above max is rejected; a race that cannot be finished within the maximum returns 422 in the planner and `stopLimitExceeded` live. |
| C19 | Every pit-lane entry is recorded as pit stop, drive-through or stop-go. Only pit stops count as stops anywhere. Each pit stop records per wheel whether the tyre was changed, not changed, or cannot be told, and an unchanged tyre keeps its age in every later projection. |
| C20 | Where the sim reports damage, its cost in seconds per lap is measured after 2 clean laps, added to the remaining-race projection, and turned into carry / repair-at-next-stop / box-to-repair advice. Damaged laps never enter pace cells. Sims without damage channels show none. |
| C21 | One strategy snapshot carries plan, execution, options, limits, pit stops with tyre changes and lap-loss measurements, pit-lane entries, damage and pace evidence. WebSocket push, route and agent tool expose the same payload, with or without a plan. |
| C22 | In live racing every plan value is computed on the server and pushed to the UI over the WebSocket as a whole snapshot on each change, and at once on connect. The UI computes none of it and does not poll or refetch. Planning outside a race is HTTP request and response, also computed on the server. |
| C23 | Every strategy change in a race is recorded once as a typed strategy event (new plan created, off plan, faster plan offered, box suggestion, pit stop, penalty pass, damage, limit exceeded, conditions), listed for the driver live and in session review, published in the snapshot, and unchanged by restart or replay. |
| C24 | Strategy events reach the driver's race engineer through the app's central trigger and callout engine from the race engineer branch, as `Strategy` trigger events. Strategy adds no event system, speech route or voice setting, sends each event once, and behaves identically where the engine is absent. |
| C25 | When a replacement plan is created during a live race, the radio dock shows "New plan created." and the `qwen-v3` voice says it, once, without waiting for pit exit. No other strategy event is called out in this work. |

## Quality acceptance

C1–C25 prove the behaviour exists. S and L scenario cases pin exact outputs. Q1–Q20 prove it is good enough to trust in a race. Each is a pass/fail number measured on recorded data, deterministic, and a release blocker. A threshold changes only by editing this table.

**Quality corpus**: at least 3 recorded races of 20+ laps with at least one pit stop, across at least 2 sims, including one wet or mixed race, with no safety car (a non-goal). Stored as `.riqdump` fixtures. Model cases replay the corpus through the real ingest pipeline into an isolated `DATA_DIR`; nothing is fitted from hand-written rows. If the corpus cannot be recorded, the affected cases are reported as blocked, never as passed.

| ID | Quality case | Method | Pass when |
|---|---|---|---|
| Q1 | Pace prediction accuracy | Per corpus race: fit cells on laps before the race plus the first 30% of race laps, predict the remaining clean laps | Measured cells: mean absolute error ≤ 0.6% of lap time and mean signed error within ±0.2% |
| Q2 | Projected race time accuracy | Per corpus race: project the plan actually driven from pre-race evidence, compare with actual race time | Error ≤ 1.0% of race time, and actual time inside projected ± `marginSeconds` |
| Q3 | Margin is usable | Same projections as Q2 | `marginSeconds` ≤ 3% of race time for measured plans, so the gate can let a faster plan through |
| Q4 | Pit loss accuracy | Leave one stop out per car and track with 3+ measured stops; predict its pit loss from its actual service | Absolute error ≤ 2.0 s for total pit loss; lane loss and service time each ≤ 1.5 s |
| Q5 | Optimiser finds the optimum | 200 seeded random inputs (≤ 30 laps, ≤ 3 compounds) against exhaustive search | Best plan's projected time within 0.01 s of exhaustive best in all 200 |
| Q6 | Never infeasible, never slower than today | Every plan returned in Q5 and in E1–E28, including replacement plans | Passes the existing plan validation; best plan's projected time ≤ the fewest-stops plan's under the same evidence |
| Q7 | Stop and tyre-change detection | Every fixture with pit-lane activity, including existing pit-cycle, rewind and telemetry-gap fixtures, plus drive-through, stop-go, fuel-only, two-tyre and four-tyre stops; fixture notes state the true kind and the wheels changed | Every pit-lane entry gets the right kind; every serviced stop recorded on its lap; zero stops recorded for drive-throughs, stop-gos, rewinds, gaps and garage resets; `tyresChanged` right for every wheel, with `null` only where wear before the stop was below 0.005 |
| Q8 | Live advice is stable | Live replay of each corpus race | Between triggers (stop, off-plan event, wetness change, new forecast) `active` and `planId` change at most once and the suggested box lap moves by at most 1 lap between consecutive laps |
| Q9 | Deterministic | Run optimise twice on equal input; replay each live fixture twice | Identical `RankedPlan[]` and identical final `RacePlanExecution` apart from timestamps |
| Q10 | Confidence is honest | All ranked plans in Q1–Q2 and E1–E28 | `confidence: "measured"` only when every cell the plan uses has `validLaps ≥ 5` and pit time is `measured`; otherwise `low` |
| Q11 | Live telemetry is not slowed | Replay bench with and without an active plan; backfill running during live replay | Ingest throughput within 5% of baseline; execution state published within 1 s of the lap being saved; broadcast stays at 30 Hz |
| Q12 | Nothing existing regresses | Existing `packages/race-strategy/test/e2e/` specs and a database saved by the previous release | All specs pass unchanged; every saved plan loads, validates and can be made active |
| Q13 | Pit time decides stop count correctly | For 50 seeded inputs, compute the break-even pit loss at which one more stop equals one fewer; run the optimiser with pit loss 10% below and 10% above it | Extra stop chosen below break-even plus margin and not above, in all 50; projected time difference between N and N+1 stops changes by exactly the pit loss changed |
| Q14 | Pit time scales with service | Corpus stops, plus seeded plans differing only in fuel added or tyres changed | Predicted service time rises with fuel added and with a tyre change; the fitted `serviceComposition` matches each corpus sim's observed behaviour; `pitSeconds` equals the sum of per-stop pit loss |
| Q15 | Pit time reaches the driver's plan | Real app, cold start: Generate, change the pit-time settings, Generate again; timed-race variant | Projected time moves by stops × the change; a large enough pit loss drops a stop; in the timed race the plan with more stops completes fewer laps once pit loss exceeds one lap time |
| Q16 | Pit lap loss data is complete and consistent | Every corpus stop with a completed out-lap | A measurement exists for each; `totalLossSeconds` = in-lap loss + out-lap loss = in-lap + out-lap − 2 × reference to 0.01 s; stationary time within 0.5 s of the stop's hand-timed value in the fixture notes; the same stop backfilled from stored frames gives the same numbers as live capture |
| Q17 | Replacement plan is prompt and sound | Every off-plan fixture (E4, E5, E6, E11, E12, E16, E18) | Created in the update for the lap or stop that revealed it, within 1 s of that lap being saved; feasible; projected finish ≤ the re-anchored original's from the same state when that is feasible; exactly one replacement plan in the session |
| Q18 | Damage cost is right | Corpus races with damage: laps before and after known from fixture notes; one race with no damage | Measured cost within 0.2 s per lap of the clean-lap difference in the notes; no cost reported in the undamaged race; pace cells identical with and without the damaged laps in history |
| Q19 | Events are complete and not noisy | Live replay of each corpus race, twice, once with a backend restart mid-race | Every change of `planId`, `active`, `stops`, `pitLaneEntries`, `damage.status`, `stopLimitExceeded` and wetness between consecutive snapshots has exactly one matching event in the same revision; no event without such a change; the two runs give identical event lists; `box-suggestion` fires at most once per lap |
| Q20 | Callouts are exact and harmless | Replay each off-plan fixture twice, once with a backend restart after the replacement plan; replay each corpus race with the engine enabled and disabled | Exactly one `live-engineer-callout` per `replacement-plan-created` event and none for any other strategy key; none repeated after restart; plans, snapshots and stored events byte-identical with the engine enabled and disabled; the Q11 limits still hold |

Q1–Q5, Q9 (optimise), Q13 and Q14 run as `bun test` files in `packages/race-strategy/test/quality/`. Q7, Q8, Q9 (replay), Q11, Q12 and Q15–Q20 run through the real app. Q6 and Q10 are assertions added to the Q5 test and to every E2E scenario that shows a ranked plan. Each case records its measured value, not only pass or fail.

## Scenario cases

Exact inputs and exact outputs. Planner cases (S) run against `optimizeRacePlan` and again through `POST /api/race-plans/optimize`; live cases (L) run through `race-plan-execution` with scripted laps. Times match to 0.1 s, laps exactly.

**Reference evidence R**, built so the optimum can be checked by hand:

- Race: 60 laps, dry. One compound, Medium: `baseLapSeconds` 90.0, `wearSlope` 10.0, `fuelSlope` null. Wear 0.01 per lap, so a lap costs 0.1 s per lap of tyre age. Tyre limit at wear 0.50 (50 laps). Fuel lasts 32 laps including reserve.
- Pit: reference lap 90.0, in-lap 98.0, out-lap 107.0, stationary 5.0 in the out-lap. So in-lap loss 8.0, out-lap loss 17.0, total pit loss 25.0, pit-lane loss 20.0. Tyres changed at every stop; fuel term 0.
- Errors: pit-time standard error 0.5, cell standard error 0.01. Margin: 1 stop 1.1 s, 2 stops 1.6 s.
- Stint cost for L laps on fresh tyres = 90 × L + 0.1 × L(L − 1)/2.

| ID | Scenario | Output |
|---|---|---|
| S1 | R | 4 options, by stop count (one compound). Recommended: "2 stops", laps 20 and 40, 5507.0 s, `pitSeconds` 50.0, `basis: "race-time"`, `confidence: "measured"`, tags `recommended`, `fastest`, windows 17–20–23 and 37–40–43. Then 1 stop on lap 30, 5512.0 s, Δ +5.0, tag `fewest-stops`; 3 stops on laps 15, 30, 45, 5517.0 s, Δ +10.0; 4 stops on laps 12, 24, 36, 48, 5533.0 s, Δ +26.0. No 0-stop option (fuel). |
| S2 | R with pit-time standard error 3.0 and cell standard error 0.05 (2-stop margin 9.0) | Recommended: 1 stop on lap 30, 5512.0 s, tags `recommended`, `fewest-stops`. Second: 2 stops, Δ −5.0, tag `fastest`: faster on paper, inside the margin. Then 3 stops Δ +5.0, 4 stops Δ +21.0. |
| S3 | R with total pit loss 40.0 | Best: 1 stop on lap 30, 5527.0 s, `pitSeconds` 40.0. 2 stops: 5537.0 s, Δ +10.0. |
| S4 | R with `minPitStops: 3` | Best: 3 stops on laps 15, 30, 45, 5517.0 s, `pitSeconds` 75.0. No plan with fewer stops is returned. |
| S5 | R with no pace cells, pit time from settings (25.0) | 1 stop, stints as `generateRacePlanStints` gives today, `basis: "fewest-stops"`, `raceSeconds: null`, `pitSeconds` 25.0, `confidence: "low"`. |
| S6 | R plus a Wet compound cell; every stint `expectedConditions: "wet"` | Every stint on Wet; Medium appears in no ranked plan. With no Wet cell: cold-start output, never Medium. |
| S7 | R with fuel for 32 laps and refuelling not allowed | 422, no plans. |
| S8 | R, measured stop as in R | `PitStopMeasurement`: reference 90.0, in-lap loss 8.0, out-lap loss 17.0, stationary 5.0 `out-lap`, total 25.0; model `inLapLossSeconds` 8.0, `outLapLossSeconds` 12.0, `laneLossSeconds` 20.0. |
| S9 | R plus a Soft compound: `baseLapSeconds` 89.0, wear 0.02 per lap (0.2 s per lap of age), limit at 25 laps | 4 options, no two with the same stop count and compound set. Recommended: "3 stops · Soft × 4", laps 15, 30, 45, 5499.0 s. Second: "2 stops · Soft – Soft – Medium", stints 18, 18, 24, stops on laps 18 and 36, 5502.8 s, Δ +3.8. Soft – Medium – Soft and Medium – Soft – Soft do not appear as separate options. No 1-stop option uses Soft for more than 25 laps. |
| S10 | R plus Soft as in S9, 12-lap race | Recommended: "0 stops · Soft", 1081.2 s, `pitSeconds` 0, tags `recommended`, `fastest`, `fewest-stops`. Second: "0 stops · Medium", 1086.6 s, Δ +5.4. Third: "1 stop · Soft – Soft", stop on lap 6, 1099.0 s, Δ +17.8. Same with F1 rules and `minPitStops: 0`; with `minPitStops: 1` no 0-stop or single-compound option appears. |
| S11 | R plus Soft as in S9, 30-lap race (Soft limit 25 laps) | No "0 stops · Soft" option. Recommended: "1 stop · Soft – Soft", stop on lap 15, 2737.0 s. "0 stops · Medium", 2743.5 s, Δ +6.5, tag `fewest-stops`. |
| S12 | S10 but Soft measured only to stint age 5 | "0 stops · Soft" carries `confidence: "low"` and a larger margin than in S10; it is recommended only if its gain over "0 stops · Medium" exceeds that margin. |
| S13 | R with `maxPitStops: 1` | One option only: 1 stop on lap 30, 5512.0 s, tags `recommended`, `fastest`, `fewest-stops`. No 2-stop option although it is 5.0 s faster. |
| S14 | R with `maxPitStops: 0` | 422 naming the maximum: fuel needs a stop. `minPitStops: 2, maxPitStops: 1`: 400. |
| S15 | S2 evidence with `minPitStops: 2, maxPitStops: 2` | One option only: 2 stops on laps 20 and 40, 5507.0 s. The margin gate does not pull it back to 1 stop. |

Live cases start from the S1 plan (stops on laps 20 and 40) under R.

| ID | Scenario | Output |
|---|---|---|
| L1 | Stop on lap 20, four tyres | On plan. No new plan. `active: "planned"`, stint 2, `remainingStopLaps: [40]`. |
| L2 | Stop on lap 21, four tyres | On plan. No new plan. `active: "re-anchored"`, `remainingStopLaps: [41]`. |
| L3 | Stop on lap 14, four tyres | Off plan, `early-stop`. Replacement plan created on lap 14: one more stop on lap 37, stints 1–14, 15–37, 38–60; remaining 46 laps projected 4215.6 s. Original plan unchanged. |
| L4 | No stop by the end of lap 21 | Off plan, `skipped-stop`. Replacement plan created at the end of lap 21: stops on laps 22 and 41; remaining 39 laps projected 3596.3 s (staying out to lap 30 with one stop would be 3601.0 s). |
| L5 | Stops on laps 20 and 40, then a stop on lap 50 | Off plan, `extra-stop`, `plannedLap: null`. Replacement plan: no further stops, final stint 51–60. |
| L6 | Stop on lap 20 with fuel only, tyres kept | Off plan, `tyres`, each wheel `change: "off-plan"`. Replacement plan created on lap 20: stop on lap 21 for tyres, then one stop splitting the last 39 laps 20/19 or 19/20 (equal time; either accepted); remaining 40 laps projected 3688.1 s. |
| L7 | Pit-lane drive-through on lap 10, no service | No stop, no measurement, no new plan. |
| L8 | Track turns wet on lap 10; Wet cell exists | Off plan, `infeasible`. Replacement plan boxes for Wet on lap 11. Without a Wet cell: no plan created, `activeFeasible: false`. |
| L9 | On plan, wear twice the modelled rate after lap 5 | No replacement plan. `active: "recalculated"` with a box suggestion once the gain passes the margin; saved plans unchanged until Adopt. |
| L10 | L3, then a stop on lap 30 instead of 37 | The same replacement plan is rewritten from lap 30; still two plans in total (original and replacement); `replacement.lap` 30. |
| L11 | L3 with no pace cells | Replacement plan from the fewest-stops fallback from lap 14, `basis: "fewest-stops"`. |
| L12 | L3, then the driver picks the original plan again | Session runs the original, re-anchored from lap 14; no new replacement until the next off-plan event. |
| L13 | L3, then restart the backend | Replacement plan still the session's plan; `stops`, `replacement` and the pit measurement persist. |
| L14 | S1 plan with `maxPitStops: 2`; stop on lap 10, then again on lap 20 | After lap 10: replacement plan with one further stop on lap 35 (25 + 25 laps), `stopLimitExceeded: false`. After lap 20: two stops made, 40 laps left, fuel for 32: replacement plan with one further stop on lap 40, `stopLimitExceeded: true`. |
| L15 | Stop-go on lap 10: 10.0 s stationary, no service; `maxPitStops: 2` | `pitLaneEntries` has one `stop-go` on lap 10 with `stationarySeconds` 10.0; `stops` empty; plan unchanged, stops still on laps 20 and 40 and both still allowed; no pit measurement; laps 10 and 11 in no pace cell. |
| L16 | Stop on lap 20 with fuel added and no wear drop (wear before 0.4); plan said change all four | `tyresChanged` all `false`, `change: "off-plan"` on all four; replacement plan continues tyre age 20 (as L6). Same stop on lap 1 with wear before 0.002 and same compound: `tyresChanged` all `null`, `change: "not-checked"`, on plan. |
| L17 | S1 plan; damage reported on lap 25; clean laps 26, 27, 28 each 1.0 s over the model | After lap 26: `status: "measuring"`, no cost used. After lap 27: `costSecondsPerLap` 1.0, `status: "measured"`. After lap 28: `costToFlagSeconds` 32.0. Laps 25–28 in no pace cell. |
| L18 | L17 with `repairSeconds` 10.0 (settings) | `advice: "repair-at-next-stop"`: the lap-40 stop has `repairAtStop: true` (20 laps × 1.0 saved for 10.0). Remaining projection = undamaged projection + 12.0 (laps 29–40) + 10.0. The stop moves earlier only through the margin gate. No replacement plan. |
| L19 | L17 with `repairSeconds` 40.0 | `advice: "carry"`, no `repairAtStop`; remaining projection = undamaged projection + 32.0. With no repair time from any source: cost shown, `advice: null`. |
| L20 | L3 (stop on lap 14, planned lap 20) | Events, in order, all on lap 14 and in one revision: `pit-stop` (planned lap 20), `off-plan` (reason `early-stop`), `replacement-plan-created` (remaining stop lap 37, projected remaining 4215.6 s). Lap-loss numbers join the `pit-stop` event after lap 15. No other events. |
| L21 | L1 (every stop on plan) | Two `pit-stop` events, laps 20 and 40; nothing else. L7 (drive-through): one `drive-through` event, nothing else. L18: `damage-detected` lap 25, `damage-measured` lap 27, `repair-advice` and `faster-plan-offered` lap 28. |
| L22 | L3 (stop on lap 14, planned lap 20) | Three events published on the strategy feed and, through the race engineer adapter, three trigger events to the engine, in order, all `family: "Strategy"`: `pit-stop`, `off-plan`, `replacement-plan-created` (`severity: "warning"`, payload `reason: "early-stop"`, `nextStopLap: 37`); the same three, same order, as the stored list in L20. Only `replacement-plan-created` renders: text "New plan created.", clip `race-engineer.replacement-plan-created`. The other two render nothing. |


## Edge cases

| Case | Handling | Criteria | E2E |
|---|---|---|---|
| Partial tyre change (2 of 4) | Per-wheel `tyresChanged`; mismatched wheels get `change: "off-plan"`; replacement plan (`tyres`) | C8, C15 | E11 |
| Extra stop beyond plan stints | `plannedLap: null`, last stint index kept; replacement plan (`extra-stop`) | C7, C15 | E12 |
| Stop 1 lap off its planned lap | On plan: re-anchored, no replacement | C7 | E4 |
| Second off-plan event in a session | Same replacement plan rewritten | C16 | E18 |
| Off plan with no pace cells | Replacement from the fewest-stops fallback | C15 | E18 |
| Driver returns to the original plan | Allowed through the plan picker; same event does not fire again | C16 | E19 |
| Out-lap never completes | Stop recorded, `measured: null`, nothing stored for the pit-time model | C17 | E20 |
| Stint before the stop has under 3 clean laps | Reference lap from the pace cell, `referenceSource: "pace-model"`; with no cell, no measurement | C17 | E20 |
| Two service events in one pit-lane entry | Coalesced into one stop (existing `SameService`) | C7 | E4 |
| Weather change mid-stint | New measurement segment, not a stop; wetness change triggers recalculation | C7, C12 | E13 |
| Compound without a pace cell | Excluded from candidates; cold start only if none is measured | C5 | E2, E15 |
| Timed race | Laps from duration ÷ projected pace; plan with most laps wins | C4 | E14 |
| Plan does not match car or track | No execution state; existing applicability rule | C7 | E17 |
| Recalculation flip-flop | Margin gate to enter, gain ≤ 0 to leave | C9 | E7 |
| Running plan infeasible | Replacement plan (`infeasible`); `activeFeasible: false` and no plan if none is feasible | C15, C16 | E13, E16 |
| No forecast (old recording, unsupported sim, no session) | `forecastSource: "none"`; driver values or default | C12 | E2, E3 |
| Mixed compounds on one lap | Lap joins no pace cell | C2 | unit only: no E2E-visible result |

## E2E scenarios

Run Playwright in `packages/race-strategy/test/e2e/` through the real app with `.riqdump` fixtures created by `bun run fixtures:create`. No mocks of the backend. C14 is the one criterion without an E2E scenario: a time budget on a pure function is not observable through the app, so a timed test of `optimizeRacePlan` covers it.

| ID | Setup | Action | Expected | Covers |
|---|---|---|---|---|
| E1 | ACC fixture with clean laps on two compounds, dry | Finish laps, open planner | Pace evidence lists both cells; Generate shows up to 4 strategy options that differ in stops or compounds, each with label, time delta, confidence and pit windows; choosing one loads it as the draft | C1–C4 |
| E2 | Fresh DATA_DIR | Generate | Fewest-stops plan marked low confidence; conditions marked default | C5, C12 |
| E3 | F1 fixture with forecast samples, dry; LMU live source with wet REST forecast (as in `lmu-live-strategy.spec.ts`) | Generate with the live session | F1 plan uses two dry compounds; LMU plan switches to wets for wet stints, marked from forecast; a driver-set stint keeps its value | C6, C12 |
| E4 | ACC fixture with stop on lap 19 (planned 20), fuel and tyres in one entry | Live replay | One stop recorded on lap 19; remaining stops shifted by −1; plan stint 2 active; no new plan in the plan list | C7 |
| E5 | ACC fixture skipping planned stop | Live replay past lap 21 | Replacement plan appears in the plan list and on the live card with reason skipped stop; original plan unchanged | C15 |
| E6 | Forza fixture with tyre change and plan `changeTires: false` | Live replay | Each wheel `change: "off-plan"`, `compound: "not-checked"`; replacement plan created | C8, C15 |
| E7 | ACC fixture with heavy wear | Live replay | Recalculated plan shown with box suggestion and stays shown on following laps; Adopt rewrites the plan; a second adopt with the old revision returns 409 | C9, C10 |
| E8 | After E4 | Restart backend, open session review | Stops and verdicts persist | C11 |
| E9 | ACC drive-through fixture | Live replay | No stop recorded; the entry is listed as a drive-through with its lost time; plan and stop count unchanged | C7, C19 |
| E10 | DATA_DIR seeded with past sessions that have stored frames and no `LapConditions`, one lap without frames | Start app, stream live telemetry, restart mid-backfill | Live dashboard updates without delay; pace evidence `pending` falls to 0 after restart; cells built from past laps | C13 |
| E11 | ACC fixture changing 2 of 4 tyres, plan `changeTires: true` | Live replay | Two wheels `change: "match"`, two `off-plan`; replacement plan created | C8, C15 |
| E12 | ACC fixture with one more stop than the plan | Live replay | Last stop has no planned lap; replacement plan created with reason extra stop | C7, C15 |
| E13 | ACC fixture turning wet mid-stint, no stop | Live replay | No stop recorded; recalculated plan moves to wet compound | C7, C12 |
| E14 | Timed race plan with pace evidence | Generate | Recommended option covers the most laps; other options cover fewer or take longer | C4 |
| E15 | History with a pace cell for one of two available compounds | Generate | Only the measured compound is proposed; basis `race-time` | C5 |
| E16 | ACC fixture with a stop 5 laps early so the original final stint exceeds fuel | Live replay | Replacement plan created on the stop lap with an added stop; it is feasible | C15 |
| E17 | Active plan for another car | Live replay | No execution rows on the live card; endpoint returns `null` | C7 |
| E18 | Fresh DATA_DIR; ACC fixture with two off-plan stops | Live replay, then restart backend | One replacement plan after the first stop, rewritten after the second, fewest-stops basis; exactly two plans listed; state persists after restart | C15, C16, C11 |
| E19 | After E5 | Pick the original plan in the plan picker | Session runs the original; no new replacement on following on-plan laps | C16 |
| E20 | ACC fixture with two stops, the second on the final lap | Live replay, open session review | First stop shows in-lap loss, out-lap loss, stationary and total pit loss; second shows no measurement; pace evidence pit time counts one stop | C17 |
| E21 | ACC history where 2 stops is fastest; plan with **Maximum pit stops** 1 | Generate; then set minimum 2 with maximum 1; then live replay of a fixture with two stops | Options show at most 1 stop; min above max is refused with a field error; after the second stop the live card warns that the pit stop limit is exceeded | C18 |
| E22 | ACC fixture: drive-through on one lap, later a fuel-only stop, later a stop changing all four tyres | Live replay, open session review | Three pit-lane entries: one drive-through, two pit stops; first stop shows tyres not changed, second shows all four changed; stop count is 2 | C8, C19 |
| E23 | F1 or ACC fixture with wing damage mid-race, repair time in settings shorter than the cost to the flag | Live replay | Card shows damage as measuring, then seconds per lap and cost to the flag, then repair-at-next-stop advice; adopting it marks the stop for repair; Forza session shows no damage section | C20 |
| E24 | After E22, and a race session with no plan | Call the snapshot route and the agent tool for both sessions | Both return the same payload; pit-lane entries, tyres changed, lap-loss measurements and limits match what the UI shows; the no-plan session has stops and pace evidence with `plan: null` | C21 |
| E25 | ACC fixture with an early stop (as E5), UI open; a second browser opened mid-race | Live replay; record network traffic | Replacement plan appears on the card with no HTTP request to race-plan or snapshot routes after page load; the second browser shows the current state on connect; snapshot revisions only increase; telemetry stays at 30 Hz | C22 |
| E26 | ACC fixture with an early stop (as E5), then a drive-through | Live replay; restart backend; open session review; call the snapshot tool | The event list on the live card shows pit stop, off plan, new plan created, drive-through in order, each appearing as it happens; the same list after restart and in session review; the tool returns the same events | C23 |
| E27 | E5 fixture, twice: engine enabled with the voice pack installed, then engine disabled | Live replay; record WebSocket traffic | Enabled: `Strategy` trigger events produce one callout; disabled: no callout messages, and the card, event list and replacement plan are the same in both runs | C24 |
| E28 | Dev build on the race engineer branch, voice pack installed, voice on; E5 fixture (replacement plan created while the car is in the pit lane) | Live replay; restart backend after the callout; reload the page | Radio dock shows "New plan created." once, while the car is still in the pit lane; one `live-engineer-voice-line` with clip `race-engineer.replacement-plan-created`; the browser reports delivery `completed`; no callout for the pit-stop or off-plan strategy events; nothing repeats after restart or reload; with voice muted the text still shows | C25 |

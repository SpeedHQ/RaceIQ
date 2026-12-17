# Automatic race plan — shared contract

Plans: [backend](auto-race-plan-backend-plan.md) · [UI](auto-race-plan-ui-plan.md)
ADR: [Automatic race plans](../adr/0023-automatic-race-plans.md)

Builds on: [live quick race plan](live-quick-race-plan-contract.md) (live-stint evidence),
[timed race strategy](timed-race-strategy-contract.md) (live finish lap), [race strategy](race-strategy-contract.md).

## Problem

A driver who starts a race without selecting a plan gets only the plan-less pit estimate: no stop
schedule, no adherence tracking, and no recalculation offers. AC Evo reports everything a plan needs
during the race: session type, timed or lap race, laps or time remaining, and tank capacity. RaceIQ
should create a plan automatically once the live stint has enough measured laps.

## Scope

- Games: **AC Evo only** in this change. Eligibility goes through one shared helper, so another game
  opts in by implementing its race-session classification. Other games report `unavailable` with
  reason `game`.
- A driver-selected plan always wins. RaceIQ never creates an automatic plan when the session already
  has a plan, and it never changes the driver's active plan for the car and track.

## Terms

- **Automatic plan**: a `RacePlan` whose `origin` is `"auto"`.
- **Provisional**: the automatic plan is still regenerated on each completed lap.
- **Locked**: the automatic plan is no longer regenerated. The existing recalculation offers apply from then on.

## Data shape changes

### `RacePlan.origin`

```ts
origin?: "driver" | "auto"   // absent ⇒ "driver"; stored inside race_plans.payload (no migration)
```

- `RacePlanSchema` (stored plan) carries optional `origin`. Input and save schemas are strict and have
  no `origin`, so `POST`/`PUT /api/race-plans` with `origin` returns `400 INVALID_RACE_PLAN`.
  Only the server creates automatic plans. Summaries need no field because lists exclude automatic plans.
- `GET /api/race-plans`, `GET /api/race-plans/summaries` and `GET /api/race-plans/active` **exclude**
  automatic plans. `GET /api/race-plans/:id` returns them.
- Recalculated replacements derived from an automatic plan keep `origin: "auto"` until the driver keeps the plan.

### `RaceStrategySnapshot.autoPlan`

`GET /api/race-strategy/snapshot` and the strategy snapshot WebSocket message gain:

```ts
autoPlan: AutoRacePlanStatus | null   // null ⇒ no live session for this snapshot

interface AutoRacePlanStatus {
  state: "disabled" | "unavailable" | "waiting" | "provisional" | "locked" | "kept" | "replaced" | "failed";
  reason:
    | null
    | "game"            // unavailable: game has no race-session classification
    | "not-race"        // unavailable: session type is not a race (practice, hot stint, time attack, ...)
    | "race-length"     // waiting: neither total laps nor time left is known
    | "capacity"        // waiting: FuelCapacity unknown or ≤ 0
    | "evidence"        // waiting: see `missing`
    | RacePlanOptimizeErrorCode; // failed: "invalid-pit-stop-limits" | "limit-cannot-be-met" | "no-feasible-plan"
  missing: RacePlanGenerationReadiness["missing"]; // same values and order as generation evidence; [] unless reason === "evidence"
  measuredLaps: { fuel: number; tires: number };   // from readiness.fuelLaps / readiness.tireLaps
  lockAtMeasuredLaps: number;                      // AUTO_PLAN_LOCK_LAPS (3); tyre evidence optional (fuel-only plan when tyre wear is off)
  planId: string | null;                           // set for provisional | locked | kept | replaced
  generatedLap: number | null;                     // completed lap the current plan was generated after
}
```

State meanings:

| State | Meaning | `snapshot.plan` |
|---|---|---|
| `disabled` | The **Automatic race plan** setting is off for this game. | driver plan or null |
| `unavailable` | The game or session cannot have an automatic plan (`reason` `game` or `not-race`). | driver plan or null |
| `waiting` | Eligible, but evidence, race length or capacity is still missing. | null |
| `provisional` | The automatic plan is active and is regenerated after each completed lap. | the automatic plan |
| `locked` | The automatic plan is active and no longer regenerated. | the automatic plan |
| `kept` | The driver kept the plan. It is now `origin: "driver"` and in the library. | that plan |
| `replaced` | The driver selected another plan during the session. | the driver's plan |
| `failed` | The optimizer found no feasible plan. RaceIQ retries on the next completed lap. | null |

If the session started with a driver plan, the state is `unavailable`, `disabled` or `null` and is never
`waiting`. The UI does not show automatic-plan UI for such a session (see UI plan U1).

### `POST /api/race-plans/:id/keep`

Promotes an automatic plan to a driver plan in place. The id stays the same, so session history and
execution references remain valid.

Request (strict): `{ activate: boolean }`. When `activate` is true, the plan also becomes the active plan
for its game, car and track.

Response `200`: the updated `RacePlan` (`origin: "driver"`). The name stays the server-generated name
(`<track> · <laps> laps · Auto`); the driver can rename it later in the planner.

Errors: `404 RACE_PLAN_NOT_FOUND`; `409 RACE_PLAN_NOT_AUTOMATIC` when `origin` is not `"auto"`;
`503 STRATEGY_STORAGE_UNAVAILABLE`.

### Setting

Settings gain `autoRacePlanEnabled: boolean` (default `true`), a flat field beside the pit-time
fallbacks (`packages/runtime-config/settings.ts`, `packages/settings/contracts/index.ts`). It uses the
existing settings read and write routes, so no new endpoint is needed. It is global; only games that
classify race sessions act on it.

## Generation rules (server-owned, UI must not replicate)

1. **Eligibility**: the session is live, the strategy runtime's local player owns it, the game supports
   automatic plans, the session type is a race (AC Evo `acEvo.sessionType === "race"`), and the setting is on.
2. **Precedence**: when the session has no `session_race_plans` row, RaceIQ first captures the driver's
   active plan for the scope (existing behaviour). It generates an automatic plan only when no row exists afterwards.
3. **Race length**:
   - Lap race (`!isTimedRace` and `raceTotalLaps(packet)` set): `raceLength: { mode: "laps" }`,
     `totalLaps = raceTotalLaps`.
   - Timed race: `raceLength.mode = "time"`, where `durationSeconds` = time left at the lap boundary plus
     the summed completed race lap times, and `averageLapSeconds` = the readiness pace. If pace is
     missing, the state is `waiting` / `evidence` with `missing` including `pace`. During execution,
     the finish lap follows the live time left, as `livePlanFor` already does.
4. **Inputs**: capacity = `packet.FuelCapacity`. Reserve, safety margin and pit-time fallbacks use the
   same defaults as the quick race plan dialog, moved into one contract constant. Minimum stops come
   from `defaultMinPitStops`; there is no maximum. Weather comes from the live wetness bucket
   (`dry`/`wet`, else `any`).
5. **Evidence**: use `getRacePlanGenerationReport` with `liveSessionId`. Historical stints and the live
   stint both count, so a driver with history gets a plan after the first completed lap, and a driver
   without history gets one once the live stint has usable rates.
6. **Choice**: the optimizer option tagged **Recommended**. If no option is recommended, use the first option.
7. **Regeneration**: while the plan is `provisional`, RaceIQ regenerates it after each completed lap and
   updates the plan in place (same id, new `updatedAt`, execution re-anchored).
8. **Lock** at the first of these events:
   - both `measuredLaps.fuel` and `measuredLaps.tires` reach 3 (`AUTO_PLAN_LOCK_LAPS`); when tyre wear is unavailable (e.g. turned off in game), fuel laps alone count and the plan is fuel-only;
   - any pit-lane visit;
   - the next completed lap falls inside the first planned stop's window.

## Integration acceptance

- **IA1**: AC Evo lap race, no plans and no history. The status is `waiting` / `evidence` until the live
  stint has usable rates, then `provisional` with `snapshot.plan.origin === "auto"`. It becomes `locked`
  once 3 measured laps exist.
- **IA2**: The driver has an active plan for the scope when the race starts. That plan is captured and
  no automatic plan is created.
- **IA3**: The driver activates a plan during the race. The state becomes `replaced`, `snapshot.plan` is
  the driver's plan, and a `plan-switched` event is recorded.
- **IA4**: `keep` with `activate: true`. The plan appears in `GET /api/race-plans` as `origin: "driver"`
  and is active for the scope. The session's history still references the same plan id.
- **IA5**: Timed race. The automatic plan has `raceLength.mode === "time"` and its finish lap tracks time left.
- **IA6**: The setting is off, or the session is a non-race session. The status is `disabled` or
  `unavailable` / `not-race`, and no `race_plans` row is created.
- **IA7**: Automatic plans never appear in plan lists or summaries, and never become active for the scope
  without `keep`.

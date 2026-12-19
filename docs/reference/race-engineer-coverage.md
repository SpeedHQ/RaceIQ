# Race Engineer capability matrix

Which Race Engineer callout families and individual callouts can run in each game,
grouped the same way as the trigger code: **player** callouts (about your own car and
session) and **opponent** callouts (about the cars around you).

Sources:

- Family gates: `packages/live-engineer-core/src/race-engineer-triggers/catalog.ts`
  (`requiredSemanticIdsByGame`).
- Player triggers: `packages/live-engineer-core/src/race-engineer-triggers/player/`.
- Opponent triggers: `packages/live-engineer-core/src/race-engineer-triggers/opponents/`.
- Semantic availability: `packages/shared/telemetry/catalog/generated/telemetry-catalog.generated.json`.

| Status | Meaning |
|---|---|
| ✅ | Emitted and spoken |
| 🔇 | Emitted but never spoken (renderer returns `null` or the voice engine marks it non-actionable) |
| ⚠️ | Family runs, but the game has no branch that emits this callout, or it is limited (see notes) |
| ❌ | A semantic the family or callout needs is unavailable for the game (see notes) |
| ⛔ | Game-specific implementation that does not cover this game |
| — | Detector not implemented |

✅ means the semantics are **mapped**, not that a source is connected. ACC Position,
Timings and Spotter need the ACC broadcast feed at runtime.

## Family overview

### Player

| Family | FM | F1 25 | ACC | AC Evo | iRacing | LMU | AMS2 |
|---|---|---|---|---|---|---|---|
| Position | ✅ | ✅ | ✅ | ❌¹ | ✅ | ✅² | ✅³ |
| LapCounter | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| LapTimes | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Penalties | ❌⁴ | ✅ | ✅ | ❌⁴ | ❌⁴ | ❌⁴ | ❌⁴ |
| PitStops | ❌⁵ | ✅ | ✅ | ✅ | ❌⁵ | ❌⁵ | ❌⁵ |
| Fuel | ✅⁶ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Strategy | ⛔ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| PushNow | ⛔ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| RaceTime | ⛔ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| SessionEndMessages | ❌⁹ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| TyreMonitor | ✅ | ✅ | ✅ | ✅ | ❌⁷ | ✅ | ✅ |
| EngineMonitor | ❌⁸ | ❌⁸ | ✅ | ✅ | ✅ | ❌⁸ | ❌⁸ |
| DamageReporting | ⛔ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| FlagsMonitor | ❌⁹ | ✅ | ✅ | ✅ | ⚠️¹⁰ | ✅ | ❌⁹ |
| ConditionsMonitor | ❌¹¹ | ✅ | ✅ | ❌¹¹ | ❌¹¹ | ✅ | ❌¹¹ |
| OvertakingAidsMonitor (DRS) | ⛔ | ⛔ | ⛔ | ✅ | ⛔ | ⛔ | ⛔ |
| Battery | — | — | — | — | — | — | — |

### Opponents

| Family | FM | F1 25 | ACC | AC Evo | iRacing | LMU | AMS2 |
|---|---|---|---|---|---|---|---|
| Timings | ⛔ | ✅ | ✅ | ✅ | ✅ | ⚠️¹² | ❌¹³ |
| Opponents | ❌¹⁴ | ✅ | ✅ | ❌¹⁴ | ✅ | ✅ | ❌¹³ |
| MulticlassWarnings | ❌ | ❌¹⁵ | ✅ | ❌ | ❌¹⁵ | ❌¹⁵ | ❌¹³ |
| DriverSwaps | ⛔ | ⛔ | ✅ | ⛔ | ⛔ | ⛔ | ⛔ |
| Spotter | ❌¹⁶ | ❌¹⁶ | ❌¹⁶ | ❌¹⁶ | ✅ | ❌¹⁶ | ❌¹⁶ |
| WatchedOpponents | — | — | — | — | — | — | — |
| FrozenOrderMonitor | — | — | — | — | — | — | — |
| Ratings | — | — | — | — | — | — | — |

### Family notes

1. AC Evo lacks `identity.player-car-class-id` and `race.competitor.car-class-id`.
2. LMU speaks only when `race.competitor.class-position` equals `race.competitor.position`
   for every car (a single-class field). Silent in multiclass races.
3. AMS2 has no class data, so it reports overall `race.race-position`, as Forza does.
4. `race.penalties` (ACC uses `race.penalty-code`). LMU exposes `race.penalty-count`, a
   different semantic that no trigger reads yet.
5. `race.pit-status`. iRacing, LMU and AMS2 expose `race.on-pit-road` instead; Forza
   exposes neither. The pit-entry and pit-exit callouts are silent in every game anyway.
6. Forza reports fuel as a fraction with no tank capacity, so there are no litres.
   RaceIQ derives `fuel.laps-remaining` from the fuel percentage used per clean lap;
   the Fuel family reads that instead of volume and fuel per lap.
7. iRacing has no live tyre temperatures (`tire.temperature.core` or surface).
8. `engine.coolant-temperature`. LMU exposes `engine.water-temperature`, a separate
   semantic that is not consumed.
9. No flag source: Forza lacks `race.flag-status`; AMS2 has no flag channels. Forza
   also has no session state, total laps or finish status, so it cannot tell when the
   race ends.
10. iRacing maps only the repair (meatball) bit of `session.session-flags`.
11. `weather.rain-intensity` (F1 uses `weather.weather-type`, ACC
    `weather.rain-intensity-code`).
12. LMU gap callouts use the native `timing.gap.car-ahead` / `timing.gap.car-behind`.
    The gap tracker sees one car each way, so battle-ahead (needs two cars ahead),
    incidents and hazards do not fire.
13. AMS2 exposes no competitor data.
14. `race.competitor.car-index`, `race.competitor.laps-complete`.
15. `race.competitor.connected` (F1, iRacing, LMU); iRacing also lacks world positions.
16. `identity.car-left-right`. The proximity-based `live-spotter` system is separate and
    has wider coverage.

## Per-callout breakdown

The family gate is only the first check. Each family emits several callouts
(`eventKey`), and some callouts have game-specific branches, need extra semantics,
or are dropped by the renderer or voice engine.

### Player callouts

#### Session and position

| Callout | Family | FM | F1 25 | ACC | AC Evo | iRacing | LMU | AMS2 |
|---|---|---|---|---|---|---|---|---|
| `position-changed` | Position | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| `pre-lights` | LapCounter | ❌ | ❌ | ✅ | ✅ | ✅ | ✅ | ❌ |
| `green-flag` | LapCounter | ❌ | ✅ | ✅ | ❌ | ✅ | ✅ | ❌ |
| `final-lap` | LapCounter | ❌ | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| `lap-completed` | LapCounter / LapTimes | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `pace-update` | LapTimes | ❌ᵃ | ✅ | ❌ᵃ | ✅ | ✅ | ✅ | ❌ᵃ |
| `race-time-remaining` | RaceTime | ⛔ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| `race-finished` (`-p1`…`-p3`) | SessionEndMessages | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `session-ended` | SessionEndMessages | ❌ | ⛔ | ✅ | ⛔ | ⛔ | ⛔ | ⛔ |

- Race-start and final-lap callouts belong to the LapCounter family because one
  trigger tracks lap and session phase; the family is not lap counting only.
- `pre-lights` / `green-flag`: iRacing and ACC read `session.session-state`; LMU reads
  `session.game-phase` (3 formation, 5 green); F1 speaks `green-flag` at lights out
  (`race.race-start-at`) and has no formation signal. AC Evo announces `pre-lights` when
  the car leaves its garage box in a race; its `session.session-phase` is only read in
  free roam, so there is no green signal. FM and AMS2 expose no flag, session-state or
  start signal.
- `final-lap`: F1 and ACC compare lap number with `timing.total-laps`; AC Evo reads
  `timing.is-last-lap`; iRacing reads the white bit of `session.session-flags`. FM, LMU
  and AMS2 expose no scheduled lap count.
- `lap-completed` / `pace-update` skip pit laps using `race.pit-status`, or
  `race.on-pit-road` in iRacing, LMU and AMS2 (checked separately, not aliased).
- `race-finished` carries the finishing position from `race.race-position`. ACC and
  AC Evo fire at the first line crossing under the checkered `race.flag-status`;
  iRacing at the first crossing after the checkered bit of `session.session-flags`;
  F1 when `race.result-status` turns finished (3); LMU and AMS2 when
  `race.finish-status` turns finished (1). AMS2 maps its native `mRaceState` into
  that status. A DNF or disqualification is not announced.
- `session-ended` uses ACC's terminal session states only.

#### Strategy, fuel and pits

| Callout | Family | FM | F1 25 | ACC | AC Evo | iRacing | LMU | AMS2 |
|---|---|---|---|---|---|---|---|---|
| `fuel-low`, `fuel-critical` | Fuel | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `pit-this-lap`, `pit-pit-pit` | Fuel | ✅ᵇ | ⚠️ᵇ | ⚠️ᵇ | ⚠️ᵇ | ⚠️ᵇ | ⚠️ᵇ | ⚠️ᵇ |
| `fuel-save-required`, `fuel-to-finish` | Strategy | ⛔ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| `push-now` | PushNow | ⛔ | ⛔ | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| `pit-entry`, `pit-exit` | PitStops | ❌ | 🔇 | 🔇 | 🔇 | ❌ | ❌ | ❌ |
| Race-plan callouts ᶜ | Strategy pipeline | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

#### Race control and conditions

| Callout | Family | FM | F1 25 | ACC | AC Evo | iRacing | LMU | AMS2 |
|---|---|---|---|---|---|---|---|---|
| `flag-change` | FlagsMonitor | ❌ | ✅ | ✅ | ✅ | ⚠️ | ✅ᵈ | ❌ |
| `penalty-issued` | Penalties | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `rain-changed` | ConditionsMonitor | ❌ | ✅ | ✅ | ❌ | ❌ | ✅ | ❌ |
| `drs-open`, `drs-closed` | OvertakingAidsMonitor | ⛔ | ⛔ | ⛔ | ✅ | ⛔ | ⛔ | ⛔ |

#### Car health

| Callout | Family | FM | F1 25 | ACC | AC Evo | iRacing | LMU | AMS2 |
|---|---|---|---|---|---|---|---|---|
| `tyres-cold`, `tyres-hot`, `tyres-cooking` | TyreMonitor | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ |
| `tyres-normal` | TyreMonitor | 🔇 | ⚠️ | ⚠️ | ⚠️ | ❌ | 🔇 | 🔇 |
| `water-temperature-hot`, `-clear` | EngineMonitor | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| `damage-reported` | DamageReporting | ⛔ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

- Forza, LMU and AMS2 judge tyres from surface temperature once per lap; the others
  use core temperature in sector 2.

### Opponent callouts

| Callout | Family | FM | F1 25 | ACC | AC Evo | iRacing | LMU | AMS2 |
|---|---|---|---|---|---|---|---|---|
| `gap-{ahead,behind}-{closing,growing}` | Timings | ⛔ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| `gap-*-still-*`, `gap-*-reversed-*` | Timings | ⛔ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| `battle-ahead` | Timings | ⛔ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ❌ |
| `incident-crash`, `incident-pileup` | Timings | ⛔ | ✅ | ✅ᵉ | ✅ | ✅ | ⚠️ | ❌ |
| `hazard-stopped-ahead`, `hazard-slow-ahead` | Timings | ⛔ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ❌ |
| `opponent-lap-completed` | Opponents | ❌ | 🔇 | 🔇 | ❌ | 🔇 | 🔇 | ❌ |
| `multiclass-traffic` | MulticlassWarnings | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `driver-changed` | DriverSwaps | ⛔ | ⛔ | ✅ | ⛔ | ⛔ | ⛔ | ⛔ |
| `spotter-position` | Spotter | ❌ | ❌ | ❌ | ❌ | 🔇ᶠ | ❌ | ❌ |

- All Timings callouts also need the gap-trend context supplied by the live pipeline
  (`packages/live-engineer-core/src/gap-trend.ts`). LMU's `lmu-native` source reads the
  native gaps to the cars directly ahead and behind only.

### Callout notes

- ᵃ Needs `timing.lap-fraction`.
- ᵇ The pit window is only armed when `fuel-critical` fires in Forza
  (`player/strategy-triggers.ts`), so `pit-this-lap` fires only in Forza, on the next
  lap after the critical call. `pit-pit-pit` also needs the distance to pit entry.
- ᶜ Strategy events bypass the family gate (`race-engineer-triggers/strategy-events.ts`).
  Only `replacement-plan-created`, `plan-switched` (including `plan-adopted`),
  `auto-plan-ready` and `strategy-pending` have spoken lines. `pit-stop`, `drive-through`,
  `stop-go`, `off-plan`, `box-suggestion`, `repair-advice`, damage and conditions events,
  and the faster-plan events are emitted but silent.
- ᵈ LMU maps `race.yellow-flag-state` 1–5 to yellow and 7 to red, a non-zero
  `race.sector-flags` to a local yellow, and `race.primary-flag` 6 to blue.
- ᵉ ACC has no `timing.lap-fraction`, so incidents are never graded as ahead.
- ᶠ The trigger fires but the voice engine treats it as non-actionable. Spoken spotter
  calls come from the separate proximity radar, which this catalog does not gate.

## Fuel per lap

`fuel.fuel-per-lap` is native in ACC and AC Evo and derived for F1 25, iRacing, LMU and
AMS2 (`raceiq.fuel.fuel-per-lap`: mean fuel-volume drop over the last five clean laps).
Forza has no fuel volume, so RaceIQ derives `fuel.laps-remaining` instead
(`raceiq.fuel.laps-remaining`: fuel percentage divided by the mean percentage drop over
the same clean laps).

Regenerate these tables when the trigger catalog, trigger branches or telemetry
catalog mappings change.

# Gap trend (car ahead / car behind pace): contract

Plans: [backend](gap-trend-backend-plan.md) · [UI](gap-trend-ui-plan.md)

## Problem

Drivers want to know whether they are catching the car ahead and whether the car behind is catching them. The proximity radar (`packages/live-engineer-core/src/proximity-radar.ts`) only sees cars within `RADAR_RANGE_M` (20 m), so it cannot answer this. The trend is derived from the **native gap channels** the Relative widget already reads; no gap is ever computed from world positions or lap distance.

## Gap sources (chosen by schema, never by game id)

| Precedence | Semantic | Ahead gap | Behind gap | Neighbour identity |
|---|---|---|---|---|
| 1 | `timing.competitor.relative-gap` (iRacing) | nearest negative value, sign flipped | nearest positive value | car index (row index); pace car skipped |
| 2 | `timing.gap-ahead-ms` / `timing.gap-behind-ms` (ACC, AC Evo) | `gap-ahead-ms / 1000` | `gap-behind-ms / 1000` | ACC: car index of `race.competitor.position` = player ± 1. AC Evo: none (`null`) |
| 3 | `race.competitor.position` + `timing.competitor.gap-to-ahead` (F1 25) | player row's `gap-to-ahead` | row at position + 1, its `gap-to-ahead` | car index |
| 4 | None of the above: the standings board read from the screen (Forza Motorsport, see [ADR 0038](../adr/0038-read-standings-from-the-screen.md)) | board gap of position - 1 | board gap of position + 1 | `screen:<position>` |

No source → `context.gapTrend` is absent.

## Wire shape

`packages/shared/telemetry/live/gap-trend.ts`, attached as `LiveTelemetryFrameMessageV1.context.gapTrend?: LiveGapTrendData | null`.

```ts
export type GapTrendDirection = "closing" | "opening" | "stable";

export interface LiveGapTrendNeighbour {
  /** Competitor car index as string; null when the game reports no neighbour identity (AC Evo). */
  carId: string | null;
  /** Current native gap, seconds, always >= 0. */
  gapS: number;
  /** Null until the sample window spans GAP_TREND_MIN_SPAN_MS. */
  direction: GapTrendDirection | null;
  /** Seconds per lap the gap is shrinking; negative = gap growing. Null when direction is null or no reference lap. */
  closingSPerLap: number | null;
}

export interface LiveGapTrendData {
  version: 1;
  state: "live" | "waiting";
  ahead: LiveGapTrendNeighbour | null;
  behind: LiveGapTrendNeighbour | null;
}

export const GAP_TREND_WINDOW_MS = 20_000;
export const GAP_TREND_MIN_SPAN_MS = 10_000;
export const GAP_TREND_STABLE_S_PER_S = 0.0015;
export const GAP_TREND_JUMP_S = 2;
```

Sign rule, both sides: **positive `closingSPerLap` = gap shrinking**. Ahead + closing → player gaining. Behind + closing → car behind gaining.

## Semantics

- Slope: least-squares fit of `gapS` against session time over samples in the last `GAP_TREND_WINDOW_MS`.
- `direction`: `|slope| < GAP_TREND_STABLE_S_PER_S` → `stable`; slope < 0 → `closing`; slope > 0 → `opening`.
- `closingSPerLap = -slope × referenceLapS`. `referenceLapS` = the player's last completed lap time when finite and > 0, else `null`.
- `state: "waiting"` when a source exists but neither side has a valid gap this frame.

Screen gaps are only shown to a tenth of a second, so they use a 60 s window, a 30 s minimum span and a stable limit of 0.004 s/s. The board is read [about every 5 s](../adr/0039-read-the-standings-board-when-it-matters.md), and the last accepted gap counts until the next read. Screen gaps are `stable` until the shown gap has moved by more than one tenth.

### Window reset (side's samples cleared, `direction` back to `null`)

| ID | Condition |
|---|---|
| R1 | Neighbour `carId` changes (overtake, either side) |
| R2 | Neighbour or player is in the pit lane (`race.competitor.pit-status` / `race.pit-status`) |
| R3 | Consecutive gap samples differ by more than `GAP_TREND_JUMP_S` (only reset path for AC Evo identity swaps) |
| R4 | Stream, session or timeline epoch changes |
| R5 | Gap not finite, negative, or > 120 s |
| R6 | Session time goes backwards |

## Engineer callout

`triggerTimings` (`packages/live-engineer-core/src/race-engineer-triggers/timing-opponent-triggers.ts`) reads `LiveGapTrendData` from the trigger context instead of its private 10 s sampler. Event keys (`gap-ahead-closing`, `gap-ahead-growing`, `gap-behind-closing`, `gap-behind-growing`), the 30 s cooldown, race-only / green-flag / out-of-pits gating and the payload fields `competitorIndex`, `gapSeconds` stay; payload adds `closingSPerLap`. Announce when `|closingSPerLap| >= 0.3` and the gap is <= 5 s. AC Evo (no identity) uses `subjectId: "ahead"` / `"behind"`.

## Integration acceptance criteria

| ID | Criterion |
|---|---|
| C1 | Replaying a race recording with a neighbour, the overlay Relative widget shows a trend marker on the ahead/behind row within 12 s of the neighbour appearing. |
| C2 | The marker direction and value match `context.gapTrend` in the same frame (no client-side recomputation). |
| C3 | Games without a gap source (e.g. FM 2023 while the board is not read) never show a trend marker and the Relative widget is unchanged. |
| C4 | An overtake (R1) clears the marker for that side until a new window fills. |
| C5 | Engineer `gap-*` callouts fire for ACC, AC Evo, iRacing and F1 from the same tracker values. |

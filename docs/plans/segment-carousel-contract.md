# Segment carousel overlay contract

Status: agreed. Plans: [Backend](segment-carousel-backend-plan.md), [UI](segment-carousel-ui-plan.md). Extends the [game overlays contract](game-overlays-contract.md) widget rules.

## Outcome

A new overlay widget `segments` shows a horizontal carousel of the track's named segments (corners and straights). It centres the segment the driver is in and scrolls as each boundary is crossed. Each card shows the driver's time in that segment this lap and the delta to the same segment on the session best lap.

## Wire: `frame.context.segments`

Added to `LiveTelemetryFrameMessageV1.context` (`packages/shared/telemetry/live/contracts.ts`). Types live in `packages/shared/racing/live/types.ts`.

```ts
export type LiveSegmentState = "done" | "active" | "upcoming";

export interface LiveSegmentTimingEntry {
  /** Stable within one track: segment index in curated order, as a string. */
  key: string;
  name: string;
  type: "corner" | "straight";
  /** Official turn number (corners only). */
  number?: number;
  state: LiveSegmentState;
  /** done: segment time this lap; active: elapsed since entry; upcoming: null. Seconds. */
  timeS: number | null;
  /** Same segment on the session best lap. null until a valid best lap exists. Seconds. */
  referenceS: number | null;
  /** done: timeS vs reference; active: running delta since entry; upcoming/no reference: null. Negative = faster. */
  deltaS: number | null;
  /** Most recent completed pass of this segment: this lap once done, else the previous lap. */
  lastTimeS: number | null;
  /** Delta of that pass against the reference at the time it completed. */
  lastDeltaS: number | null;
}

export type LiveSegmentTiming =
  | { status: "unsupported"; reason: "no-lap-distance" | "no-segments" }
  | {
    status: "live";
    lapNumber: number;
    /** Index into `segments` of the active entry; null before the first boundary is crossed (e.g. on an out lap before timing starts). */
    activeIndex: number | null;
    /** Session best lap time the references come from; null until one exists. */
    referenceLapS: number | null;
    segments: LiveSegmentTimingEntry[];
  };
```

`context.segments` is omitted while no session/track identity exists. It is present on every frame once tracking starts.

## Semantics

- **Segments**: `resolveLapSegments(gameId, trackId)` (`packages/backend-core/lap-analysis/insights.ts`), corners and straights, curated order. Empty list -> `unsupported / no-segments`.
- **Position**: lap fraction from the same lap-distance source as the sector tracker (`lapDistanceFor` in `packages/backend-core/live-strategy/sector-tracker.ts`). None -> `unsupported / no-lap-distance`.
- **Timing**: per-lap time-at-fraction trace sampled from `CurrentLap`. Segment time = `t(endFrac) - t(startFrac)`, both interpolated at the exact boundary fraction.
- **Reference**: the session best **valid** lap (same validity rule the lap detector uses for best lap). Reference segment time is computed from that lap's trace the same way. A new best lap replaces every reference at lap end.
- **Delta**: `deltaS = timeS - referenceS` for `done`. For `active`, `deltaS = (elapsed now) - (reference time from startFrac to current fraction)`.
- **Wraparound segment** (`startFrac > endFrac`, crosses the line): timed continuously across the lap change; reference = best lap `(lapTime - t(startFrac)) + t(endFrac)`. It stays `active` into the new lap until `endFrac`, then becomes `done` on the new lap.
- **Lap change**: every non-wrap entry resets to `upcoming` with `timeS`/`deltaS` null; `referenceS` and `lastTimeS`/`lastDeltaS` are kept. A segment ending at the line (`endFrac` 1) never shows `done` in-lap; its pass is recorded into `lastTimeS`/`lastDeltaS` from the completed lap time at the change.
- **Reset**: session, track or car change clears traces and references (same trigger as `SectorTracker.reset`).
- **Pit lane / invalid lap**: times still shown; an invalid lap never becomes the reference.
- **Rewind/teleport** (fraction jumps backwards mid-lap by more than one segment): segments after the new position go back to `upcoming`; no negative times are emitted.

## Widget

| Widget | Shows | Required data | Size (px) |
| --- | --- | --- | --- |
| `segments` | Carousel of segments: name, time, delta | `context.segments` | 640 x 120 |

- `waiting` while no frame / no `context.segments`; `unsupported` for `status: "unsupported"`.
- Active card in the rightmost slot, with the segments just driven to its left; transition animates horizontally on `activeIndex` change. Wrap from last to first segment scrolls forward, not backward across the whole list.
- Upcoming cards behind the active card (previous lap's tail after the line) show `lastTimeS`/`lastDeltaS` instead of the reference.
- Card: name (or `T<number>`), time (`m:ss.mmm` style via `formatSegmentTime`), delta (`formatSegmentDelta`; green negative, red positive, muted null). Upcoming cards show `referenceS` muted when present.

## Integration acceptance

- IA1 Replay of a recorded multi-lap session through the live pipeline yields `context.segments.status === "live"` with `activeIndex` advancing in order and `done` times summing to the lap time within 0.1 s (final frame may be one packet short of the line).
- IA2 After the first valid lap completes, lap 2 entries carry `referenceS` and `deltaS` for each `done` segment.
- IA3 Overlay page `/overlay?widget=segments` renders the active segment card in the rightmost slot and its delta tone matches the sign of `deltaS`.
- IA4 Track without curated segments renders the `unsupported` state.

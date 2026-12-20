# Proximity radar contract

Plans: [backend](proximity-radar-backend-plan.md) · [UI](proximity-radar-ui-plan.md)

## Summary

A server-side `ProximityRadar` processor turns each resolved live frame into a player-centred radar snapshot. The snapshot ships to clients on the existing telemetry frame as `frame.context.radar`. The same processor owns side-by-side detection and publishes spotter events on the event bus; the Race Engineer voice engine consumes those events instead of computing its own.

## Shared type

Authoritative definition: `packages/shared/telemetry/live/radar.ts` (owned by the coordinator, written before either plan starts).

```ts
export const RADAR_RANGE_M = 20;

export type RadarSideCount = 0 | 1 | 2;

export interface LiveRadarCar {
  /** Stable per-session competitor id (game car index as string). */
  id: string;
  /** Metres along the player's travel direction; positive = ahead. */
  forwardM: number;
  /** Metres across the player's travel direction; positive = right. */
  rightM: number;
  /** Opponent heading relative to the player's, radians, positive = clockwise; null when the game reports no competitor yaw. */
  headingRad: number | null;
  /** "close" = alongside with < 1 m lateral gap, "near" = alongside, "none" otherwise. */
  alongside: "none" | "near" | "close";
}

export interface LiveRadarData {
  version: 1;
  /** "positions": world positions of competitors. "native-side": game only reports side occupancy (iRacing CarLeftRight). */
  source: "positions" | "native-side";
  /** "waiting": supported but no usable heading/positions yet. */
  state: "live" | "waiting";
  rangeM: number;
  player: { lengthM: number; widthM: number };
  /** Only cars with |forwardM| <= rangeM and |rightM| <= rangeM; nearest first; empty for "native-side". Max 16. */
  cars: readonly LiveRadarCar[];
  left: RadarSideCount;
  right: RadarSideCount;
}
```

`LiveTelemetryFrameMessageV1.context.radar?: LiveRadarData | null`:

- absent or `null` → radar unsupported for this game/frame (UI shows "unsupported").
- present with `state: "waiting"` → UI shows waiting.
- present with `state: "live"` → UI renders.

Example (`positions`):

```json
{ "version": 1, "source": "positions", "state": "live", "rangeM": 20,
  "player": { "lengthM": 4.8, "widthM": 1.8 },
  "cars": [{ "id": "7", "forwardM": 1.2, "rightM": -2.3, "headingRad": 0.02, "alongside": "near" }],
  "left": 1, "right": 0 }
```

## Semantics

- Source data (native only, never substituted): `motion.competitor.position-x/-z`, `identity.player-car-index`, optional `motion.competitor.yaw`, `motion.competitor.speed`, `race.competitor.is-pace-car`, ACC connected flags; iRacing `identity.car-left-right`.
- Player heading: travel direction from the player's own competitor-position history (game-agnostic; no yaw sign conventions). Updated once the player moved ≥ 0.5 m; held while stationary. No heading yet → `state: "waiting"`.
- `left`/`right`: number of cars alongside on that side (capped at 2). Alongside = longitudinal overlap within player length (+0.4 m behind), lateral within 3 × width. iRacing native codes: 1 clear, 2 left, 3 right, 4 both, 5 two left, 6 two right; 0/other → `state: "waiting"`.
- Opponent with speed delta > 20 m/s, pace car, disconnected car, or the player index is excluded.

## Event bus

- Source `"proximity-radar"`, type `"spotter-events"`, published with `publishTransient` only when non-empty.
- Payload: `{ sessionId: string; sourceSequence: number; events: readonly SpotterEventV1[] }` (`SpotterEventV1` from `packages/live-engineer-core/contracts/spotter-contracts.ts`, unchanged).
- Spotter suppression (formation lap, pit, caution, speed < 2.78 m/s) and enter/still-there/clear timing stay in `SpotterTracker`, now driven by the radar.
- Ordering: pipeline publishes the race-engineer trigger batch for a frame before the radar events of the same frame, so the voice engine's latest frame matches.

## Integration acceptance

- IA-1: With a live ACC/F1/AC Evo stream, the radar widget shows nearby cars in the correct relative position (ahead above, left on left).
- IA-2: iRacing shows side bars only from `identity.car-left-right`.
- IA-3: A car moving alongside produces exactly one "Car left/right" Race Engineer radio call and one clear call, same as before this change.
- IA-4: FM 2023 / LMU: `context.radar` absent; widget hidden from picker.

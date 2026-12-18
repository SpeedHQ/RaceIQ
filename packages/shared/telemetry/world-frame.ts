/**
 * The world frame every consumer of `motion.position-*` and `motion.yaw` relies on:
 * right-handed and Y-up. Looking along +Z, +X lies on the driver's LEFT; a car with yaw
 * `θ` travels along `(sin θ, cos θ)`, so yaw grows as it turns left.
 *
 * Every adapter reports positions in this frame. Headings differ: ACC's native heading
 * grows towards the driver's right and is converted here; AC Evo converts in its parser.
 * `apps/backend/test/telemetry/world-frame.test.ts` checks every game against recordings.
 */
export interface PlanarDirection {
  x: number;
  z: number;
}

export interface VehicleOffset {
  forwardM: number;
  /** Positive on the driver's right. */
  rightM: number;
}

const CLOCKWISE_HEADING_GAMES: ReadonlySet<string> = new Set(["acc"]);

/** Converts a game's native heading (player or competitor) into canonical yaw. */
export function canonicalYaw(gameId: string, nativeYaw: number): number {
  return CLOCKWISE_HEADING_GAMES.has(gameId) ? -nativeYaw : nativeYaw;
}

/** A world-frame offset `(dx, dz)` seen from a car travelling along the unit vector `heading`. */
export function toVehicleOffset(dx: number, dz: number, heading: PlanarDirection): VehicleOffset {
  return {
    forwardM: dx * heading.x + dz * heading.z,
    rightM: dz * heading.x - dx * heading.z,
  };
}

/** How far canonical `yaw` is rotated clockwise (towards the driver's right) from `referenceYaw`, in (-π, π]. */
export function yawRightOf(yaw: number, referenceYaw: number): number {
  const delta = referenceYaw - yaw;
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}

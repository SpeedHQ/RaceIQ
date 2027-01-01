import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

/** A recorded Forza pit entry stayed within 5.7 m of the mapped pit lane. */
const PIT_LANE_REACH_M = 8;

export function isNearPitLane(pitLane: readonly Point[], x: number, z: number): boolean {
  for (let index = 1; index < pitLane.length; index++) {
    const from = pitLane[index - 1]!;
    const alongX = pitLane[index]!.x - from.x;
    const alongZ = pitLane[index]!.z - from.z;
    const length2 = alongX * alongX + alongZ * alongZ;
    const along = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - from.x) * alongX + (z - from.z) * alongZ) / length2));
    if (Math.hypot(x - from.x - alongX * along, z - from.z - alongZ * along) <= PIT_LANE_REACH_M) return true;
  }
  return false;
}

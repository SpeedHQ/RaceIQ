import type { CornerAdvice } from "../../../coaching/coaching-model";

const APPROACH_M = 70;
const STEP_M = 2;
const SLOWEST_MPS = 2;

/** Seconds driven at each distance, both rising. */
export interface Timeline {
  time: number[];
  distance: number[];
}

interface PointPair {
  target: number | null;
  yours: number | null;
}

/** The stretch of road shown for one corner. All distances are on the apex's lap, so a corner at the start line may go below zero or past the lap length. */
export interface CornerStretch {
  apex: number;
  brake: PointPair;
  throttle: PointPair;
  from: number;
  to: number;
}

export function cornerStretch(corner: CornerAdvice, lapLength: number): CornerStretch {
  const apex = corner.apexDistance;
  const beside = (distance: number | null) => (distance === null ? null : distance + Math.round((apex - distance) / lapLength) * lapLength);
  const brake = { target: beside(corner.brake.target), yours: beside(corner.brake.yours) };
  const throttle = { target: beside(corner.throttle.target), yours: beside(corner.throttle.yours) };
  const points = [apex, brake.target, brake.yours, throttle.target, throttle.yours].filter((point) => point !== null);
  return {
    apex, brake, throttle,
    from: Math.max(apex - lapLength / 2, Math.min(...points) - APPROACH_M),
    to: Math.min(apex + lapLength / 2, Math.max(...points) + APPROACH_M),
  };
}

export function buildTimeline(speedAt: (distance: number) => number, from: number, to: number): Timeline {
  const time = [0], distance = [from];
  const speed = (at: number) => Math.max(SLOWEST_MPS, speedAt(at));
  while (distance.at(-1)! < to) {
    const start = distance.at(-1)!;
    const end = Math.min(to, start + STEP_M);
    time.push(time.at(-1)! + (2 * (end - start)) / (speed(start) + speed(end)));
    distance.push(end);
  }
  return { time, distance };
}

export function distanceAtTime({ time, distance }: Timeline, at: number): number {
  const next = time.findIndex((value) => value >= at);
  if (next < 0) return distance.at(-1)!;
  if (next === 0) return distance[0]!;
  const span = time[next]! - time[next - 1]!;
  return distance[next - 1]! + (distance[next]! - distance[next - 1]!) * ((at - time[next - 1]!) / span);
}

import type { LiveCompetitorView, LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { Point } from "../../../contracts";

/** Joining the track needs this much time before the next car. */
const CLEAR_GAP_S = 8;

export interface PitExitCall {
  clear: boolean;
  /** The next car past the pit exit. */
  car: string;
  seconds: number;
  /** Cars passing before the next gap, and the time until that gap. */
  carsBeforeGap: number;
  clearInSeconds: number;
}

/** Finds how far around a closed track line a position is, from 0 to 1. */
export function trackFractionFinder(outline: readonly Point[]): ((point: Point) => number) | null {
  const segments: { from: Point; dx: number; dz: number; length: number; start: number }[] = [];
  let total = 0;
  outline.forEach((from, index) => {
    const to = outline[(index + 1) % outline.length];
    const dx = to.x - from.x, dz = to.z - from.z, length = Math.hypot(dx, dz);
    if (length === 0) return;
    segments.push({ from, dx, dz, length, start: total });
    total += length;
  });
  if (segments.length < 3 || !Number.isFinite(total)) return null;
  return ({ x, z }) => {
    let nearest = Number.POSITIVE_INFINITY;
    let along = 0;
    for (const { from, dx, dz, length, start } of segments) {
      const part = Math.max(0, Math.min(1, ((x - from.x) * dx + (z - from.z) * dz) / (length * length)));
      const distance = (x - from.x - dx * part) ** 2 + (z - from.z - dz * part) ** 2;
      if (distance >= nearest) continue;
      nearest = distance;
      along = start + part * length;
    }
    return along / total;
  };
}

/** Where the pit lane joins the track. The lane can be drawn in either direction, and it covers less than half a lap. */
export function pitExitFraction(findFraction: (point: Point) => number, pitLane: readonly Point[] | null | undefined): number | null {
  const first = pitLane?.[0], last = pitLane?.at(-1);
  if (!first || !last || first === last) return null;
  const start = findFraction(first), end = findFraction(last);
  return (end - start + 1) % 1 < 0.5 ? end : start;
}

const inPits = ({ pitStatus }: LiveCompetitorView) => pitStatus === true || pitStatus === "in_pit" || pitStatus === "pit_lane";

/** The cars around the player. Their positions use the same coordinates as the track line. */
export function otherCars(view: LiveTelemetryView): LiveCompetitorView[] {
  return view.competitors.filter((car) => car.connected !== false && (car.carIndex == null || car.carIndex !== view.identity.playerCarIndex));
}

export const carName = ({ position, carNumber, carIndex }: LiveCompetitorView) => (position != null && position > 0 ? `P${position}` : `#${carNumber ?? carIndex ?? ""}`);

/** Null when a car on the track has no known position or pace, so "Clear" is never a guess. */
export function pitExitCall(cars: readonly LiveCompetitorView[], findFraction: (point: Point) => number, exit: number, playerLapS: number | undefined): PitExitCall | null {
  const arrivals: { car: string; seconds: number }[] = [];
  for (const car of cars) {
    if (inPits(car)) continue;
    const lapS = car.lastLapS && car.lastLapS > 0 ? car.lastLapS : playerLapS;
    if (car.worldX == null || car.worldZ == null || !lapS || lapS <= 0) return null;
    arrivals.push({ car: carName(car), seconds: ((exit - findFraction({ x: car.worldX, z: car.worldZ }) + 1) % 1) * lapS });
  }
  if (arrivals.length === 0) return null;
  arrivals.sort((a, b) => a.seconds - b.seconds);
  let last = 0;
  while (last < arrivals.length - 1 && arrivals[last + 1].seconds - arrivals[last].seconds < CLEAR_GAP_S) last++;
  return { clear: arrivals[0].seconds >= CLEAR_GAP_S, ...arrivals[0], carsBeforeGap: last + 1, clearInSeconds: arrivals[last].seconds };
}

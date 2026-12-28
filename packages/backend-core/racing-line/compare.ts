import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import { trackExcursions, wheelsOutside } from "@raceiq/analysis-core/racing/analysis/laps/track-excursions";
import type { LapCornerComparison, LapExcursion, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

export type ReadyRacingLine = Extract<PersonalRacingLine, { status: "ready" }>;

export interface LapLineComparison {
  offset: { median: number; p95: number };
  distance: number[];
  corners: LapCornerComparison[];
  excursions: LapExcursion[];
}

const SEARCH_WINDOW = 60;
const RESCAN_DISTANCE = 50;
export const BRAKE_ON = 25;
const FULL_THROTTLE = 230;
const LOOK_BACK = 150;
const LOOK_AHEAD = 80;

export interface LineProjection {
  station: Int32Array;
  offset: Float32Array;
}

/** Nearest line station per point, walking with the car so hairpins and parallel sections do not jump. */
export class LineStationWalker {
  private readonly count: number;
  private readonly xs: Float64Array;
  private readonly zs: Float64Array;
  private hint = -1;

  constructor(points: readonly (readonly [number, number])[]) {
    this.count = points.length;
    this.xs = Float64Array.from(points, (p) => p[0]);
    this.zs = Float64Array.from(points, (p) => p[1]);
  }

  private scan(x: number, z: number, from: number, to: number) {
    const n = this.count;
    let best = Math.max(this.hint, 0);
    let bestDistance = Infinity;
    for (let k = from; k <= to; k++) {
      const i = ((k % n) + n) % n;
      const distance = (x - this.xs[i]) ** 2 + (z - this.zs[i]) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return { best, bestDistance };
  }

  /** `offset` is NaN, and the station the previous one, while the position is not finite. */
  project(x: number, z: number): { station: number; offset: number } {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return { station: Math.max(this.hint, 0), offset: Number.NaN };
    let found = this.hint < 0 ? this.scan(x, z, 0, this.count - 1) : this.scan(x, z, this.hint - SEARCH_WINDOW, this.hint + SEARCH_WINDOW);
    if (found.bestDistance > RESCAN_DISTANCE ** 2) {
      const full = this.scan(x, z, 0, this.count - 1);
      if (full.bestDistance < found.bestDistance) found = full;
    }
    this.hint = found.best;
    return { station: found.best, offset: Math.sqrt(found.bestDistance) };
  }
}

export function projectOntoLine(packets: readonly TelemetryPacket[], points: readonly (readonly [number, number])[]): LineProjection {
  const walker = new LineStationWalker(points);
  const station = new Int32Array(packets.length);
  const offset = new Float32Array(packets.length);
  for (let frame = 0; frame < packets.length; frame++) {
    const projected = walker.project(packets[frame].PositionX, packets[frame].PositionZ);
    station[frame] = projected.station;
    offset[frame] = projected.offset;
  }
  return { station, offset };
}

export function offsetPercentile(offsets: ArrayLike<number>, fraction: number): number {
  const finite: number[] = [];
  for (let i = 0; i < offsets.length; i++) if (Number.isFinite(offsets[i])) finite.push(offsets[i]);
  if (finite.length === 0) return 0;
  finite.sort((a, b) => a - b);
  return finite[Math.min(finite.length - 1, Math.floor(finite.length * fraction))];
}

export function lineTimes(distance: readonly number[], speed: readonly number[]): Float64Array {
  const time = new Float64Array(distance.length);
  for (let i = 1; i < distance.length; i++) time[i] = time[i - 1] + (distance[i] - distance[i - 1]) / Math.max(1, (speed[i] + speed[i - 1]) / 2);
  return time;
}

export function interpolateAtDistance(distance: readonly number[], time: ArrayLike<number>, at: number): number {
  let low = 0, high = distance.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (distance[mid] <= at) low = mid; else high = mid - 1;
  }
  if (low === distance.length - 1) return time[low];
  const span = distance[low + 1] - distance[low];
  return time[low] + (span > 0 ? (time[low + 1] - time[low]) * (at - distance[low]) / span : 0);
}

export function wrapDistance(s: number, origin: number, length: number): number {
  return (((s - origin) % length) + length) % length;
}

/** Seconds the line takes from one line distance to another, wrapping past the start. */
export function plannedElapsedFor(line: ReadyRacingLine): (from: number, to: number) => number {
  const stationDistance = line.line.distance;
  const speed = line.line.speed;
  const targetTime = lineTimes(stationDistance, speed);
  const lastStation = stationDistance.length - 1;
  const targetLapTime = targetTime[lastStation] + (line.line.length - stationDistance[lastStation]) / Math.max(1, (speed[lastStation] + speed[0]) / 2);
  return (from, to) => {
    const start = interpolateAtDistance(stationDistance, targetTime, from), end = interpolateAtDistance(stationDistance, targetTime, to);
    return to >= from ? end - start : targetLapTime - start + end;
  };
}

export interface CornerGeometry {
  origin: number;
  lookBack: number;
  end: number;
  brakeW: number;
  apexW: number;
  throttleW: number;
}

/** Window of one corner along the line, in distance from `origin`. */
export function cornerGeometry(line: ReadyRacingLine, k: number): CornerGeometry {
  const { length } = line.line;
  const target = line.corners[k];
  const previousExit = line.corners[(k - 1 + line.corners.length) % line.corners.length].fullThrottleAt;
  const lookBack = line.corners.length > 1 ? Math.min(LOOK_BACK, wrapDistance(target.brakeAt, previousExit, length)) : LOOK_BACK;
  const origin = (target.brakeAt - lookBack + length) % length;
  return {
    origin,
    lookBack,
    end: wrapDistance(target.fullThrottleAt, origin, length) + LOOK_AHEAD,
    brakeW: wrapDistance(target.brakeAt, origin, length),
    apexW: wrapDistance(target.apexAt, origin, length),
    throttleW: wrapDistance(target.fullThrottleAt, origin, length),
  };
}

function windowTimeDelta(window: readonly WindowFrame[], brakeW: number, throttleW: number, elapsed: Float64Array, planned: () => number): number | null {
  const brakeEntry = window.find((candidate) => candidate.w >= brakeW);
  const throttleEntry = window.find((candidate) => candidate.w >= throttleW);
  if (!brakeEntry || !throttleEntry || throttleEntry.frame <= brakeEntry.frame) return null;
  return elapsed[throttleEntry.frame] - elapsed[brakeEntry.frame] - planned();
}

function apexEvents(window: readonly WindowFrame[], packets: readonly TelemetryPacket[], lookBack: number) {
  const apexWindow = window.filter((entry) => entry.w >= lookBack);
  if (apexWindow.length === 0) return null;
  const apex = apexWindow.reduce((low, entry) => (packets[entry.frame].Speed < packets[low.frame].Speed ? entry : low));
  const brake = window.find((entry) => packets[entry.frame].Brake > BRAKE_ON && entry.w <= apex.w);
  const throttle = window.find((entry) => entry.w >= apex.w && packets[entry.frame].Accel >= FULL_THROTTLE);
  return { apex, brake, throttle };
}

interface WindowFrame { w: number; frame: number }

function cornerWindow(distance: readonly number[], along: (frame: number) => number, end: number): WindowFrame[] {
  const window: WindowFrame[] = [];
  for (let frame = 0; frame < distance.length; frame++) {
    const w = along(frame);
    if (w <= end) window.push({ w, frame });
  }
  return window.sort((a, b) => a.w - b.w || a.frame - b.frame);
}

function worstWheelsOut(window: readonly WindowFrame[], wheels: { pit: ArrayLike<unknown>; count: ArrayLike<number> }): number {
  let worst = 0;
  for (const { frame } of window) if (!wheels.pit[frame] && wheels.count[frame] > worst) worst = wheels.count[frame];
  return worst;
}

export function compareLapToLine(
  line: ReadyRacingLine,
  lap: { gameId: string; trackId: string; telemetry: readonly TelemetryPacket[] },
): LapLineComparison {
  const packets = lap.telemetry;
  const { points, distance: stationDistance, length } = line.line;
  const projection = projectOntoLine(packets, points);
  const distance = Array.from(projection.station, (station) => stationDistance[station]);

  const boundary = tryGetServerGame(lap.gameId)?.trackGeometry?.boundaries(lap.trackId);
  const wheels = wheelsOutside(packets as TelemetryPacket[], { leftEdge: boundary?.leftEdge ?? [], rightEdge: boundary?.rightEdge ?? [], pitLane: boundary?.pitLane ?? null });
  const dt = frameDt(packets as TelemetryPacket[]);
  const elapsed = new Float64Array(packets.length);
  for (let frame = 1; frame < packets.length; frame++) elapsed[frame] = elapsed[frame - 1] + dt[frame - 1];
  const targetElapsed = plannedElapsedFor(line);

  const offsetPoints = Array.from(projection.offset).filter((_, i) => !wheels.pit[i]);
  const offset = { median: offsetPercentile(offsetPoints, 0.5), p95: offsetPercentile(offsetPoints, 0.95) };

  const corners: LapCornerComparison[] = line.corners.map((target, k) => {
    const { origin, lookBack, end, brakeW, throttleW } = cornerGeometry(line, k);
    const window = cornerWindow(distance, (frame) => wrapDistance(distance[frame], origin, length), end);
    const wheelsOut = worstWheelsOut(window, wheels);
    const timeDelta = windowTimeDelta(window, brakeW, throttleW, elapsed, () => targetElapsed(target.brakeAt, target.fullThrottleAt));
    const events = apexEvents(window, packets, lookBack);
    if (!events) {
      return { index: target.index, brakeAt: null, apexSpeed: null, fullThrottleAt: null, brakeDelta: null, apexSpeedDelta: null, fullThrottleDelta: null, timeDelta, wheelsOut: wheelsOut as 0 | 1 | 2 | 3 | 4 };
    }
    const { apex, brake, throttle } = events;
    const apexSpeed = packets[apex.frame].Speed;
    return {
      index: target.index,
      brakeAt: brake ? distance[brake.frame] : null,
      apexSpeed,
      fullThrottleAt: throttle ? distance[throttle.frame] : null,
      brakeDelta: brake ? brake.w - brakeW : null,
      apexSpeedDelta: apexSpeed - target.apexSpeed,
      fullThrottleDelta: throttle ? throttle.w - throttleW : null,
      timeDelta,
      wheelsOut: wheelsOut as 0 | 1 | 2 | 3 | 4,
    };
  });

  const excursions: LapExcursion[] = trackExcursions(wheels, dt).map((run) => ({
    startDistance: distance[run.start],
    endDistance: distance[run.end],
    startFrame: run.start,
    endFrame: run.end,
    maxWheelsOut: Math.min(4, Math.max(1, run.maxWheelsOut)) as 1 | 2 | 3 | 4,
  }));

  return { offset, distance, corners, excursions };
}

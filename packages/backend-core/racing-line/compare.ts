import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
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
const BRAKE_ON = 25;
const FULL_THROTTLE = 230;
const LOOK_BACK = 150;
const LOOK_AHEAD = 80;

export interface LineProjection {
  station: Int32Array;
  offset: Float32Array;
}

/** Nearest line station per frame, walking with the car so hairpins and parallel sections do not jump. */
export function projectOntoLine(packets: readonly TelemetryPacket[], points: readonly (readonly [number, number])[]): LineProjection {
  const n = points.length;
  const xs = Float64Array.from(points, (p) => p[0]);
  const zs = Float64Array.from(points, (p) => p[1]);
  const station = new Int32Array(packets.length);
  const offset = new Float32Array(packets.length);
  let hint = -1;
  const scan = (x: number, z: number, from: number, to: number) => {
    let best = Math.max(hint, 0);
    let bestDistance = Infinity;
    for (let k = from; k <= to; k++) {
      const i = ((k % n) + n) % n;
      const distance = (x - xs[i]) ** 2 + (z - zs[i]) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return { best, bestDistance };
  };
  for (let frame = 0; frame < packets.length; frame++) {
    const x = packets[frame].PositionX;
    const z = packets[frame].PositionZ;
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      station[frame] = Math.max(hint, 0);
      offset[frame] = Number.NaN;
      continue;
    }
    let found = hint < 0 ? scan(x, z, 0, n - 1) : scan(x, z, hint - SEARCH_WINDOW, hint + SEARCH_WINDOW);
    if (found.bestDistance > RESCAN_DISTANCE ** 2) {
      const full = scan(x, z, 0, n - 1);
      if (full.bestDistance < found.bestDistance) found = full;
    }
    hint = found.best;
    station[frame] = found.best;
    offset[frame] = Math.sqrt(found.bestDistance);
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

export function compareLapToLine(
  line: ReadyRacingLine,
  lap: { gameId: string; trackId: string; telemetry: readonly TelemetryPacket[] },
): LapLineComparison {
  const packets = lap.telemetry;
  const { points, distance: stationDistance, length } = line.line;
  const projection = projectOntoLine(packets, points);
  const distance = Array.from(projection.station, (station) => stationDistance[station]);

  const boundary = getTrackBoundariesById(lap.trackId, lap.gameId);
  const wheels = wheelsOutside(packets as TelemetryPacket[], { leftEdge: boundary?.leftEdge ?? [], rightEdge: boundary?.rightEdge ?? [], pitLane: boundary?.pitLane ?? null });
  const dt = frameDt(packets as TelemetryPacket[]);

  const offsetPoints = Array.from(projection.offset).filter((_, i) => !wheels.pit[i]);
  const offset = { median: offsetPercentile(offsetPoints, 0.5), p95: offsetPercentile(offsetPoints, 0.95) };

  const wrap = (s: number, origin: number) => (((s - origin) % length) + length) % length;
  const corners: LapCornerComparison[] = line.corners.map((target, k) => {
    const previousExit = line.corners[(k - 1 + line.corners.length) % line.corners.length].fullThrottleAt;
    const lookBack = line.corners.length > 1 ? Math.min(LOOK_BACK, wrap(target.brakeAt, previousExit)) : LOOK_BACK;
    const origin = (target.brakeAt - lookBack + length) % length;
    const end = wrap(target.fullThrottleAt, origin) + LOOK_AHEAD;
    const window: { w: number; frame: number }[] = [];
    for (let frame = 0; frame < packets.length; frame++) {
      const w = wrap(distance[frame], origin);
      if (w <= end) window.push({ w, frame });
    }
    window.sort((a, b) => a.w - b.w || a.frame - b.frame);
    let wheelsOut = 0;
    for (const { frame } of window) if (!wheels.pit[frame] && wheels.count[frame] > wheelsOut) wheelsOut = wheels.count[frame];
    const apexWindow = window.filter((entry) => entry.w >= lookBack);
    if (apexWindow.length === 0) {
      return { index: target.index, brakeAt: null, apexSpeed: null, fullThrottleAt: null, brakeDelta: null, apexSpeedDelta: null, fullThrottleDelta: null, wheelsOut: wheelsOut as 0 | 1 | 2 | 3 | 4 };
    }
    const apex = apexWindow.reduce((low, entry) => (packets[entry.frame].Speed < packets[low.frame].Speed ? entry : low));
    const brake = window.find((entry) => packets[entry.frame].Brake > BRAKE_ON && entry.w <= apex.w);
    const throttle = window.find((entry) => entry.w >= apex.w && packets[entry.frame].Accel >= FULL_THROTTLE);
    const apexSpeed = packets[apex.frame].Speed;
    return {
      index: target.index,
      brakeAt: brake ? distance[brake.frame] : null,
      apexSpeed,
      fullThrottleAt: throttle ? distance[throttle.frame] : null,
      brakeDelta: brake ? brake.w - wrap(target.brakeAt, origin) : null,
      apexSpeedDelta: apexSpeed - target.apexSpeed,
      fullThrottleDelta: throttle ? throttle.w - wrap(target.fullThrottleAt, origin) : null,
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

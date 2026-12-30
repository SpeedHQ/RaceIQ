import type { AlignedLapTrace } from "./alignment/types";
import { makeTrackProjection } from "@raceiq/shared/racing/tracks/projection";

/** The channels of a lap its losses are computed from. */
type LossTrace = Pick<AlignedLapTrace, "lapId" | "lapTime" | "elapsedTimeS" | "speedMps" | "throttle" | "brake" | "gear" | "positionX" | "positionZ">;

/** Laps on one distance grid. */
interface LossLapSet {
  distanceMeters: ArrayLike<number>;
  stepMeters: number;
  laps: readonly LossTrace[];
}

export interface CornerZone {
  index: number;
  label: string;
  distanceStart: number;
  distanceEnd: number;
}

export interface CornerLoss {
  index: number;
  label: string;
  startIdx: number;
  endIdx: number;
  apexIdx: number;
  refApexIdx: number;
  lossS: number;
  lap: CornerInputs;
  ref: CornerInputs;
}

interface CornerInputs {
  minSpeedMps: number;
  gear: number;
  brakeBeforeApexM: number | null;
}

export type LossLevel = "gain" | "even" | "minor" | "major";

export interface LapLoss {
  /** Seconds behind (+) or ahead (-) of the reference at each grid point. */
  deltaS: Float32Array;
  levels: LossLevel[];
  /** Metres right (+) or left (-) of the reference line. */
  offsetM: Float32Array;
  corners: CornerLoss[];
  gapS: number;
  /** Lap-time difference missing from the recordings, so from `gapS` too. */
  unrecordedS: number;
}

const RATE_HALF_WINDOW_M = 30;
const BRAKE_ON = 0.1;
const POWER_ON = 0.5;
const POWER_GAP_M = 10;
const MAX_BRAKE_LOOKBACK_M = 350;

function lossLevel(secondsPer100M: number): LossLevel {
  if (secondsPer100M < -0.008) return "gain";
  if (secondsPer100M < 0.008) return "even";
  return secondsPer100M < 0.04 ? "minor" : "major";
}

function inputsAt(lap: LossTrace, start: number, end: number, stepM: number): CornerInputs & { apexIdx: number } {
  let apexIdx = start;
  for (let i = start; i <= end; i++) if (lap.speedMps[i] < lap.speedMps[apexIdx]) apexIdx = i;
  const limit = Math.max(0, apexIdx - Math.round(MAX_BRAKE_LOOKBACK_M / stepM));
  let brakeIdx: number | null = null;
  let powerM = 0;
  // A brief release splits one braking zone; only going back to power ends it.
  for (let i = apexIdx; i >= limit && powerM < POWER_GAP_M; i--) {
    if (lap.brake[i] >= BRAKE_ON) {
      brakeIdx = i;
      powerM = 0;
    } else if (brakeIdx != null && lap.throttle[i] >= POWER_ON) powerM += stepM;
  }
  return { apexIdx, minSpeedMps: lap.speedMps[apexIdx], gear: lap.gear[apexIdx], brakeBeforeApexM: brakeIdx == null ? null : (apexIdx - brakeIdx) * stepM };
}

/** Zones tile the whole lap, so corner losses always add up to the lap gap. */
export function computeLapLoss(set: LossLapSet, lapId: number, refId: number, zones: readonly CornerZone[]): LapLoss | null {
  const lap = set.laps.find((candidate) => candidate.lapId === lapId);
  const ref = set.laps.find((candidate) => candidate.lapId === refId);
  const n = set.distanceMeters.length;
  if (!lap || !ref || n < 3) return null;

  const deltaS = new Float32Array(n);
  const origin = lap.elapsedTimeS[0] - ref.elapsedTimeS[0];
  for (let i = 0; i < n; i++) deltaS[i] = lap.elapsedTimeS[i] - ref.elapsedTimeS[i] - origin;

  const w = Math.max(1, Math.round(RATE_HALF_WINDOW_M / set.stepMeters));
  const levels = Array.from({ length: n }, (_, i) => {
    const a = Math.max(0, i - w);
    const b = Math.min(n - 1, i + w);
    return lossLevel(((deltaS[b] - deltaS[a]) / ((b - a) * set.stepMeters)) * 100);
  });

  const ordered = [...zones].sort((a, b) => a.distanceStart - b.distanceStart);
  const at = (frac: number) => Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
  const corners = ordered.map((zone, i): CornerLoss => {
    const startIdx = i === 0 ? 0 : at((ordered[i - 1].distanceEnd + zone.distanceStart) / 2);
    const endIdx = i === ordered.length - 1 ? n - 1 : at((zone.distanceEnd + ordered[i + 1].distanceStart) / 2);
    const { apexIdx, ...lapInputs } = inputsAt(lap, at(zone.distanceStart), at(zone.distanceEnd), set.stepMeters);
    const { apexIdx: refApexIdx, ...refInputs } = inputsAt(ref, at(zone.distanceStart), at(zone.distanceEnd), set.stepMeters);
    return { index: i, label: zone.label, startIdx, endIdx, apexIdx, refApexIdx, lossS: deltaS[endIdx] - deltaS[startIdx], lap: lapInputs, ref: refInputs };
  });

  return { deltaS, levels, offsetM: lateralOffset(lap, ref, w), corners, gapS: deltaS[n - 1], unrecordedS: lap.lapTime - ref.lapTime - deltaS[n - 1] };
}

/** Corner whose zone holds the grid point; a shared boundary belongs to the corner that starts there. */
export function cornerIndexAt(loss: LapLoss, index: number): number | null {
  for (let i = loss.corners.length - 1; i >= 0; i--) if (index >= loss.corners[i].startIdx) return i;
  return null;
}

/** Grid point the lap had reached at a time on its own clock. */
export function gridIndexAtTime(lap: AlignedLapTrace, time: number): number {
  let low = 0;
  let high = lap.elapsedTimeS.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (lap.elapsedTimeS[middle] <= time) low = middle;
    else high = middle - 1;
  }
  return low;
}

function lateralOffset(lap: LossTrace, ref: LossTrace, reach: number): Float32Array {
  const n = ref.positionX.length;
  const out = new Float32Array(n);
  const points = Array.from({ length: n }, (_, i) => ({ x: ref.positionX[i], z: ref.positionZ[i] }));
  // Left/right must match the drawn map, so the projection decides handedness.
  const projection = makeTrackProjection(points, { width: 1000, height: 1000, padPx: 0 });
  if (!projection) return out;
  const p0 = projection.project({ x: 0, z: 0 });
  const px = projection.project({ x: 1, z: 0 });
  const pz = projection.project({ x: 0, z: 1 });
  const handed = Math.sign((px.x - p0.x) * (pz.y - p0.y) - (px.y - p0.y) * (pz.x - p0.x));
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - reach);
    const b = Math.min(n - 1, i + reach);
    const tx = ref.positionX[b] - ref.positionX[a];
    const tz = ref.positionZ[b] - ref.positionZ[a];
    const length = Math.hypot(tx, tz) || 1;
    out[i] = (handed * (tx * (lap.positionZ[i] - ref.positionZ[i]) - tz * (lap.positionX[i] - ref.positionX[i]))) / length;
  }
  return out;
}

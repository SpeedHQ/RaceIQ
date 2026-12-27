import type { ReplayLineSpread as LineSpreadTrace } from "../contracts/host";
import type { Point } from "@raceiq/shared/racing/tracks/track-info";
import type { SpectateLap } from "@raceiq/lap-replay-contracts";
import { projectFocusCenterline } from "./spectate-focus-lanes";
import { hasTelemetryGap } from "../shared/prepare-samples";

export type RaceLineSpread = { times: number[]; spreadM: number[] };

/** Use the same aligned track line as the 3D overlay, without elevation or dot spacing. */
export function buildRaceLineSpread(lap: SpectateLap, raceLine: readonly Point[]): RaceLineSpread | null {
  if (raceLine.length < 2) return null;
  const samples = lap.motionSamples ?? lap.samples;
  const positions = samples.map(({ values }) => {
    const x = values["motion.position-x"], z = values["motion.position-z"];
    return { x: typeof x === "number" ? x : NaN, z: typeof z === "number" ? z : NaN };
  });
  const projected = projectFocusCenterline(positions, raceLine);
  const maximumGap = "opponentLapId" in lap.replay ? 0.3 : lap.maximumGapSeconds;
  const times: number[] = [], spreadM: number[] = [];
  let hasSpread = false;
  for (let i = 0; i < samples.length; i++) {
    const { time, run } = samples[i]!;
    const previous = samples[i - 1];
    if (previous && (run !== previous.run || hasTelemetryGap(previous.time, time, maximumGap))) {
      times.push((previous.time + time) / 2);
      spreadM.push(NaN);
    }
    const point = projected[i], position = positions[i]!;
    const spread = point ? Math.hypot(point.x - position.x, point.z - position.z) : NaN;
    hasSpread ||= Number.isFinite(spread);
    times.push(time);
    spreadM.push(spread);
  }
  return hasSpread && times.length > 1 ? { times, spreadM } : null;
}

/** Mean lateral spread over the distance covered in the trailing replay second. */
export function windowLineSpread(trace: LineSpreadTrace | null | undefined, start: number, end: number): number | null {
  return trace && trace.lapCount >= 2 ? meanLineSpread(trace.fracs, trace.spreadM, start, end) : null;
}

export function meanLineSpread(positions: readonly number[], spreadM: readonly number[], start: number, end: number): number | null {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  if (positions.length < 2 || positions.length !== spreadM.length || start < positions[0] || end > positions[positions.length - 1]) return null;
  let low = 0, high = positions.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (positions[mid] < start) low = mid + 1;
    else high = mid;
  }
  if (start === end && positions[low] === start) {
    const spread = spreadM[low];
    return Number.isFinite(spread) && spread >= 0 ? spread : null;
  }
  let area = 0;
  for (let i = Math.max(1, low); i < positions.length; i++) {
    const left = positions[i - 1], right = positions[i];
    if (left > end) break;
    const a = Math.max(start, left), b = Math.min(end, right);
    if (a === b && start !== end) continue;
    const from = spreadM[i - 1], to = spreadM[i];
    if (!(right > left) || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < 0) return null;
    const at = (fraction: number) => from + (to - from) * (fraction - left) / (right - left);
    if (start === end) return at(start);
    area += (at(a) + at(b)) * (b - a) / 2;
  }
  return end > start ? area / (end - start) : null;
}

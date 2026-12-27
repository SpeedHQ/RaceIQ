import { base64ToF32 } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { ReplayWindowAxis, ReplayWindowResponse, SpectateLap, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { lapFrame, lapFrameCount } from "./spectate-frames";
import { spectateSamplePosition } from "./spectate-replay";

const EDGE_TOLERANCE = 1e-9;
const RECORDING_GAP_SECONDS = 0.5;
const RECORDING_GAP_FRACTION = 0.01;
const WINDOW_EDGE_SECONDS = 0.3;
const WINDOW_EDGE_FRACTION = 0.01;

/** One decoded window: every lap's samples back to back, lap `i` at `offsets[i]` to `offsets[i + 1]`. */
export interface FieldWindow {
  axis: ReplayWindowAxis;
  start: number;
  end: number;
  available: Uint8Array;
  lapTimes: Float64Array;
  offsets: Uint32Array;
  time: Float32Array;
  fraction: Float32Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  yaw: Float32Array;
}

export interface FieldUpdate {
  lapCount: number;
  windows: readonly FieldWindow[];
}

export type LapFraction = (time: number) => number;

/** LMU refreshes lap distance at 5 Hz: share each held step along the path driven while it was held. */
function spreadHeldFractions(fraction: Float32Array | Float64Array, x: ArrayLike<number>, z: ArrayLike<number>, travelled: Float64Array): void {
  const count = fraction.length;
  travelled[0] = 0;
  for (let index = 1; index < count; index++) {
    const step = Math.hypot(x[index]! - x[index - 1]!, z[index]! - z[index - 1]!);
    travelled[index] = travelled[index - 1]! + (Number.isFinite(step) ? step : 0);
  }
  let start = 0;
  for (let index = 1; index < count; index++) {
    if (fraction[index] === fraction[start]) continue;
    const from = fraction[start]!, rise = fraction[index]! - from, path = travelled[index]! - travelled[start]!;
    if (index - start > 1 && rise > 0 && path > 0) {
      for (let held = start + 1; held < index; held++) fraction[held] = from + rise * (travelled[held]! - travelled[start]!) / path;
    }
    start = index;
  }
}

export function windowCovers(window: FieldWindow, axis: ReplayWindowAxis, cursor: number): boolean {
  return window.axis === axis && cursor >= window.start - EDGE_TOLERANCE && cursor <= window.end + EDGE_TOLERANCE;
}

type ReadyLap = Extract<ReplayWindowResponse["laps"][number], { status: "ready" }>;
type LapChannels = ReturnType<typeof decodeLapChannels>;

function decodeLapChannels({ channels, count }: ReadyLap) {
  const decoded = {
    time: base64ToF32(channels.timeS),
    fraction: base64ToF32(channels.fraction),
    x: base64ToF32(channels.x),
    y: base64ToF32(channels.y),
    z: base64ToF32(channels.z),
    yaw: base64ToF32(channels.yaw),
    speed: base64ToF32(channels.speed),
  };
  if (Object.values(decoded).some((channel) => channel.length !== count)) throw new Error("Replay window channel length differs from its count");
  return decoded;
}

function emptyFieldWindow({ axis, laps }: ReplayWindowResponse, start: number, end: number): FieldWindow {
  let capacity = 0;
  for (const lap of laps) if (lap.status === "ready") capacity += lap.count;
  return {
    axis, start, end,
    available: new Uint8Array(laps.length),
    lapTimes: new Float64Array(laps.length),
    offsets: new Uint32Array(laps.length + 1),
    time: new Float32Array(capacity),
    fraction: new Float32Array(capacity),
    x: new Float32Array(capacity),
    y: new Float32Array(capacity),
    z: new Float32Array(capacity),
    yaw: new Float32Array(capacity),
  };
}

function isPlaced({ time, fraction, x, z, yaw }: LapChannels, index: number, axis: ReplayWindowAxis): boolean {
  return Number.isFinite(time[index]) && Number.isFinite(x[index]) && Number.isFinite(z[index]) && Number.isFinite(yaw[index])
    && (axis !== "position" || Number.isFinite(fraction[index]));
}

function followsPrior(window: FieldWindow, prior: number, { time, fraction, x, z, yaw, speed }: LapChannels, index: number, heldPoses: boolean): boolean {
  if (time[index]! <= window.time[prior]!) return false;
  if (window.axis === "position" && fraction[index]! < window.fraction[prior]!) return false;
  return !(heldPoses && speed[index]! > 0 && x[index] === window.x[prior] && z[index] === window.z[prior] && yaw[index] === window.yaw[prior]);
}

/** Copies the usable samples of one lap to `first` onwards and returns the end of what it wrote. */
function appendLap(window: FieldWindow, first: number, channels: LapChannels, heldPoses: boolean): number {
  const { time, fraction, x, y, z, yaw } = channels;
  let write = first;
  for (let index = 0; index < time.length; index++) {
    if (!isPlaced(channels, index, window.axis)) continue;
    if (write > first && !followsPrior(window, write - 1, channels, index, heldPoses)) continue;
    window.time[write] = time[index]!;
    window.fraction[write] = fraction[index]!;
    window.x[write] = x[index]!;
    window.y[write] = Number.isFinite(y[index]) ? y[index]! : 0;
    window.z[write] = z[index]!;
    window.yaw[write] = yaw[index]!;
    write++;
  }
  return write;
}

/**
 * `heldPoses` is set for games whose pose and telemetry arrive separately: a repeated pose there is late, not a stop.
 * Position windows keep each lap's first pass only.
 */
export function decodeFieldWindow(response: ReplayWindowResponse, lapIds: readonly number[], start: number, end: number, heldPoses: boolean): FieldWindow {
  const { axis, laps } = response;
  if (laps.length !== lapIds.length) throw new Error("Replay window lap count differs from the request");
  const window = emptyFieldWindow(response, start, end);
  let write = 0;
  for (const [lapIndex, lap] of laps.entries()) {
    if (lap.lapId !== lapIds[lapIndex]) throw new Error("Replay window laps differ from the request");
    window.offsets[lapIndex] = write;
    if (lap.status !== "ready") continue;
    const channels = decodeLapChannels(lap);
    if (axis === "position" && lap.count) spreadHeldFractions(channels.fraction, channels.x, channels.z, new Float64Array(lap.count));
    const first = write;
    write = appendLap(window, first, channels, heldPoses);
    window.available[lapIndex] = lap.count === 0 || write > first ? 1 : 0;
    window.lapTimes[lapIndex] = lap.lapTime;
  }
  window.offsets[laps.length] = write;
  return window;
}

function firstKeyFrom(keys: Float32Array, first: number, end: number, cursor: number): number {
  let low = first, high = end;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (keys[middle]! < cursor) low = middle + 1;
    else high = middle;
  }
  return low;
}

function isRecordingGap({ axis, time, fraction }: FieldWindow, from: number, to: number): boolean {
  return time[to]! - time[from]! > RECORDING_GAP_SECONDS && (axis === "time" || fraction[to]! - fraction[from]! > RECORDING_GAP_FRACTION);
}

/** Poses of every field lap at the cursor. Keeps its last poses while no loaded window covers the cursor. */
export class ReplayFieldView {
  /** x, y, z, yaw for each lap. */
  readonly poses: Float32Array;
  readonly visible: Uint8Array;
  private visibleCount = 0;

  constructor(lapCount: number) {
    this.poses = new Float32Array(lapCount * 4);
    this.visible = new Uint8Array(lapCount);
  }

  read(windows: readonly FieldWindow[], axis: ReplayWindowAxis, cursor: number): number {
    for (const window of windows) {
      if (!windowCovers(window, axis, cursor)) continue;
      this.visibleCount = 0;
      for (let lap = 0; lap < this.visible.length; lap++) {
        const shown = this.readLap(window, lap, cursor);
        this.visible[lap] = shown ? 1 : 0;
        if (shown) this.visibleCount++;
      }
      break;
    }
    return this.visibleCount;
  }

  private readLap(window: FieldWindow, lap: number, cursor: number): boolean {
    const first = window.offsets[lap]!, end = window.offsets[lap + 1]!;
    if (first === end) return false;
    const byTime = window.axis === "time";
    if (byTime && cursor > window.lapTimes[lap]!) return false;
    const keys = byTime ? window.time : window.fraction;
    const low = firstKeyFrom(keys, first, end, cursor);
    const edge = byTime ? WINDOW_EDGE_SECONDS : WINDOW_EDGE_FRACTION;
    if (low === end) return cursor - keys[end - 1]! <= edge && this.write(window, lap, end - 1, end - 1, 0);
    if (low === first) return keys[first]! - cursor <= edge && this.write(window, lap, first, first, 0);
    const prior = low - 1;
    if (isRecordingGap(window, prior, low)) return false;
    return this.write(window, lap, prior, low, (cursor - keys[prior]!) / (keys[low]! - keys[prior]!));
  }

  private write(window: FieldWindow, lap: number, from: number, to: number, amount: number): true {
    const { poses } = this;
    const target = lap * 4, turn = window.yaw[to]! - window.yaw[from]!;
    poses[target] = window.x[from]! + (window.x[to]! - window.x[from]!) * amount;
    poses[target + 1] = window.y[from]! + (window.y[to]! - window.y[from]!) * amount;
    poses[target + 2] = window.z[from]! + (window.z[to]! - window.z[from]!) * amount;
    poses[target + 3] = window.yaw[from]! + (turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI))) * amount;
    return true;
  }
}

function recordedDistance(lap: SpectateLap, last: boolean): number {
  const frame = lapFrame(lap, last ? lapFrameCount(lap) - 1 : 0);
  const value = frame?.values.find(({ semanticId }) => semanticId === "timing.distance-traveled")?.value;
  return typeof value === "number" ? value : Number.NaN;
}

/** Elapsed time to the lap fraction the replay-window endpoint uses. Null when the lap records no usable distance. */
export function lapFraction(lap: SpectateLap): LapFraction | null {
  const origin = recordedDistance(lap, false), length = recordedDistance(lap, true) - origin;
  if (!(length > 0)) return null;
  const times: number[] = [], fractions: number[] = [], x: number[] = [], z: number[] = [];
  for (const sample of lap.samples) {
    const distance = sample.values["timing.distance-traveled"];
    if (typeof distance !== "number" || !Number.isFinite(distance) || !Number.isFinite(sample.time)) continue;
    const position = spectateSamplePosition(sample);
    times.push(sample.time);
    fractions.push((distance - origin) / length);
    x.push(position?.x ?? Number.NaN);
    z.push(position?.z ?? Number.NaN);
  }
  if (times.length < 2) return null;
  const spread = Float64Array.from(fractions);
  spreadHeldFractions(spread, x, z, new Float64Array(times.length));
  return (time) => {
    let low = 0, high = times.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (times[middle]! < time) low = middle + 1;
      else high = middle;
    }
    let value = spread[low]!;
    if (low > 0 && times[low]! > time) {
      const span = times[low]! - times[low - 1]!;
      value = spread[low - 1]! + (value - spread[low - 1]!) * (span > 0 ? (time - times[low - 1]!) / span : 1);
    }
    return Math.max(0, Math.min(1, value));
  };
}

export function fieldAxis(snapshot: SpectateSnapshot, fraction: LapFraction | null): ReplayWindowAxis {
  return snapshot.positionLock && fraction ? "position" : "time";
}

export function fieldCursor(axis: ReplayWindowAxis, time: number, fraction: LapFraction | null): number {
  return axis === "position" && fraction ? fraction(time) : time;
}

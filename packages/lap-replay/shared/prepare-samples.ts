import { findCarriedLapFrames, type CarriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import type { SemanticReplayFrame } from "@raceiq/lap-replay-contracts";

const TELEMETRY_GAP_SECONDS = 0.1;
const TELEMETRY_GAP_TOLERANCE_SECONDS = 0.001;
const IRACING_GAP_SECONDS = 0.25;
const AC_EVO_LAP_CLOCK_JITTER_SECONDS = 0.25;
const CLOCK_ADVANCE_SECONDS = 0.001;

const LAP_CLOCK = "timing.current-lap";
const LAST_LAP = "timing.last-lap";
const DISTANCE = "timing.distance-traveled";
const SPEED = "motion.speed";
const POSITION_X = "motion.position-x";
const POSITION_Z = "motion.position-z";
const YAW = "motion.yaw";
const POSE = [POSITION_X, "motion.position-y", POSITION_Z, YAW] as const;

/** Channels the functions below read. */
export const REPLAY_SAMPLE_SEMANTIC_IDS: readonly string[] = [LAP_CLOCK, LAST_LAP, DISTANCE, SPEED, ...POSE];

export interface ReplayFrameSource {
  readonly frameCount: number;
  readonly simulator: string;
  /** Milliseconds on the clock of the lap's first frame; NaN when the frame has no such time. */
  observedAt(frame: number): number;
  sequence(frame: number): number;
  /** A finite number that is present and fresh, otherwise null. */
  number(semanticId: string, frame: number): number | null;
}

/** What the time of every frame depends on. Only the start of a lap can tell. */
export interface ReplayClock {
  readonly firstObservedAt: number | null;
  readonly carried: CarriedLapFrames | null;
  /** Lap clock at the replay's zero; null times frames by when they were observed. */
  readonly origin: number | null;
}

export interface ReplaySampleOptions {
  readonly clock: ReplayClock;
  /** Longest silence that does not end a run; the default is 0.1 s. */
  readonly maximumGapSeconds?: number;
  /** Distance reading at the start of the lap; the first reading when absent. */
  readonly distanceOrigin?: number;
  /** Whole-lap number of frame 0 of the source. */
  readonly firstFrame?: number;
}

/** One entry per moment, in time order. Frames after the previous entry's `frame`, up to this one, are its readings. */
export interface ReplaySamples {
  readonly frame: number[];
  readonly time: number[];
  /** NaN when unknown. */
  readonly distance: number[];
  /** Equal for samples of one uninterrupted stretch; numbers can be skipped. */
  readonly run: number[];
  readonly distanceOrigin: number | null;
  /** The lap clock went back, so the frames after the last sample are not part of the lap. */
  readonly stopped: boolean;
}

export function hasTelemetryGap(previousTime: number, currentTime: number, maximumGapSeconds = TELEMETRY_GAP_SECONDS): boolean {
  return currentTime - previousTime > maximumGapSeconds + TELEMETRY_GAP_TOLERANCE_SECONDS;
}

/** Permit normal sampling jitter in reduced AMS2 recordings, without bridging missing ticks. */
export function recordedTelemetryGapSeconds(timestamps: ArrayLike<number>): number {
  const intervals: number[] = [];
  for (let index = 1; index < timestamps.length; index++) {
    const interval = (timestamps[index]! - timestamps[index - 1]!) / 1000;
    if (Number.isFinite(interval) && interval > 0) intervals.push(interval);
  }
  if (intervals.length < 3) return TELEMETRY_GAP_SECONDS;
  intervals.sort((a, b) => a - b);
  // The lower quartile resists isolated dropouts and includes retained transition frames.
  const cadence = intervals[Math.floor((intervals.length - 1) / 4)]!;
  return Math.max(TELEMETRY_GAP_SECONDS, Math.min(0.25, cadence * 1.5));
}

/** `observedTimes` holds the time of every frame of the lap in milliseconds; only AMS2 needs it. */
export function replayGapSeconds(simulator: string, observedTimes: () => ArrayLike<number>): number | undefined {
  // iRacing live captures can briefly stall between otherwise contiguous SDK samples.
  if (simulator === "iracing") return IRACING_GAP_SECONDS;
  return simulator === "ams2" ? recordedTelemetryGapSeconds(observedTimes()) : undefined;
}

export function semanticFrameSource(frames: readonly SemanticReplayFrame[]): ReplayFrameSource {
  const positions = new Map(frames[0]?.values.map(({ semanticId }, position) => [semanticId, position]));
  const domain = frames.find(({ observedAt }) => Number.isFinite(observedAt.milliseconds))?.observedAt.domain;
  return {
    frameCount: frames.length,
    simulator: frames[0]?.simulator ?? "",
    observedAt: (frame) => frames[frame]!.observedAt.domain === domain ? frames[frame]!.observedAt.milliseconds : Number.NaN,
    sequence: (frame) => frames[frame]!.sequence,
    number(semanticId, frame) {
      const { values } = frames[frame]!;
      const expected = values[positions.get(semanticId) ?? -1];
      const entry = expected?.semanticId === semanticId ? expected : values.find((candidate) => candidate.semanticId === semanticId);
      if (!entry || (entry.state != null && entry.state !== "ok") || (entry.freshness != null && entry.freshness !== "fresh")) return null;
      return typeof entry.value === "number" && Number.isFinite(entry.value) ? entry.value : null;
    },
  };
}

function lapClockReader(frames: ReplayFrameSource, carried: CarriedLapFrames | null, firstFrame: number): (frame: number) => number | null {
  return (frame) => {
    const reading = frames.number(LAP_CLOCK, frame);
    return reading !== null && carried && firstFrame + frame < carried.count ? reading - carried.lineClock : reading;
  };
}

function clockAdvances(frameCount: number, lapClock: (frame: number) => number | null): boolean {
  let previous: number | null = null;
  for (let frame = 0; frame < frameCount; frame++) {
    const reading = lapClock(frame);
    if (reading === null) continue;
    if (previous !== null && reading > previous + CLOCK_ADVANCE_SECONDS) return true;
    previous = reading;
  }
  return false;
}

/** `frames` start at the first frame of the lap. */
export function measureReplayClock(frames: ReplayFrameSource): ReplayClock {
  const all = Array.from({ length: frames.frameCount }, (_, frame) => frame);
  const observed = all.find((frame) => Number.isFinite(frames.observedAt(frame)));
  const firstObservedAt = observed === undefined ? null : frames.observedAt(observed);
  // A lap split at the line can open with frames still on the previous lap's clock.
  const carried = findCarriedLapFrames(frames.simulator, all, (frame) => frames.number(LAP_CLOCK, frame), (frame) => frames.number(LAST_LAP, frame));
  const lapClock = lapClockReader(frames, carried, 0);
  if (!clockAdvances(frames.frameCount, lapClock)) return { firstObservedAt, carried, origin: null };
  // Carried frames already read seconds since the line, so the lap clock is the replay clock.
  if (carried) return { firstObservedAt, carried, origin: 0 };
  for (const frame of all) {
    const reading = lapClock(frame);
    if (reading === null || reading < 0) continue;
    const elapsed = firstObservedAt === null ? Number.NaN : (frames.observedAt(frame) - firstObservedAt) / 1000;
    return { firstObservedAt, carried, origin: reading - (elapsed > 0 ? elapsed : 0) };
  }
  return { firstObservedAt, carried, origin: null };
}

/** Seconds into the lap per frame, NaN when unknown. `previousTime` is the time of the moment before it. */
function frameClock(frames: ReplayFrameSource, clock: ReplayClock, firstFrame: number): (frame: number, previousTime: number) => number {
  const lapClock = lapClockReader(frames, clock.carried, firstFrame);
  // AC EVO can briefly report an older lap-clock reading within the same lap.
  const jitter = frames.simulator === "ac-evo" ? AC_EVO_LAP_CLOCK_JITTER_SECONDS : 0;
  return (frame, previousTime) => {
    const reading = lapClock(frame);
    if (reading === null || reading < 0 || clock.origin === null) {
      return clock.firstObservedAt === null ? Number.NaN : (frames.observedAt(frame) - clock.firstObservedAt) / 1000;
    }
    const at = reading - clock.origin;
    return at < previousTime && previousTime - at <= jitter ? previousTime : at;
  };
}

const isInLap = (time: number) => Number.isFinite(time) && time >= 0;

function missesFrames(frames: ReplayFrameSource, frame: number): boolean {
  return frames.simulator === "lmu" && frame > 0 && frames.sequence(frame) !== frames.sequence(frame - 1) + 1;
}

function holdFirstSampleFromLine({ frame, time, distance, run }: ReplaySamples): void {
  frame.unshift(frame[0]!);
  time.unshift(0);
  distance.unshift(distance[0]!);
  run.unshift(run[0]!);
}

/**
 * The moments of a lap. Frames can start in the middle of the lap when `options` describe its start; the first
 * samples then lack what the frames before them would have added.
 */
export function collectReplaySamples(frames: ReplayFrameSource, { clock, maximumGapSeconds, distanceOrigin, firstFrame = 0 }: ReplaySampleOptions): ReplaySamples {
  const timeOf = frameClock(frames, clock, firstFrame);
  const frame: number[] = [], time: number[] = [], distance: number[] = [], run: number[] = [];
  let traveledOrigin = distanceOrigin ?? null;
  let previousTime = -Infinity;
  let currentRun = 0;
  let stopped = false;
  for (let index = 0; index < frames.frameCount; index++) {
    if (missesFrames(frames, index)) currentRun++;
    const at = timeOf(index, previousTime);
    if (!isInLap(at)) {
      currentRun++;
      continue;
    }
    // A reset starts another lap; do not splice it into this one.
    if (at < previousTime - CLOCK_ADVANCE_SECONDS) {
      stopped = true;
      break;
    }
    if (hasTelemetryGap(previousTime, at, maximumGapSeconds)) currentRun++;
    const traveled = frames.number(DISTANCE, index);
    traveledOrigin ??= traveled;
    const sample = at === previousTime ? time.length - 1 : time.length;
    frame[sample] = index;
    time[sample] = at;
    distance[sample] = (traveled ?? Number.NaN) - traveledOrigin!;
    run[sample] = currentRun;
    previousTime = at;
  }
  const samples: ReplaySamples = { frame, time, distance, run, distanceOrigin: traveledOrigin, stopped };
  // The first carried frame was sampled just past the line; hold its pose from the crossing at t=0.
  if (clock.carried && firstFrame === 0 && time[0]! > 0) holdFirstSampleFromLine(samples);
  return samples;
}

/** Whether the distance of `sample` is a new reading, so that nothing before it changes the distances after it. */
export function startsDistanceStep({ distance, run }: ReplaySamples, sample: number): boolean {
  return sample === 0 || run[sample] !== run[sample - 1] || distance[sample] !== distance[sample - 1];
}

function drivenPath(frames: ReplayFrameSource, { frame }: ReplaySamples, start: number, end: number): number[] {
  const path = [0];
  for (let sample = start + 1; sample <= end; sample++) {
    const ax = frames.number(POSITION_X, frame[sample - 1]!), az = frames.number(POSITION_Z, frame[sample - 1]!);
    const bx = frames.number(POSITION_X, frame[sample]!), bz = frames.number(POSITION_Z, frame[sample]!);
    path.push(path.at(-1)! + (ax !== null && az !== null && bx !== null && bz !== null ? Math.hypot(bx - ax, bz - az) : 0));
  }
  return path;
}

/** Moves the samples between two distance readings along the path driven between them. */
function spreadStep(frames: ReplayFrameSource, samples: ReplaySamples, start: number, end: number): void {
  const { time, distance } = samples;
  const from = distance[start]!, step = distance[end]! - from;
  const path = drivenPath(frames, samples, start, end);
  const total = path.at(-1)!, duration = time[end]! - time[start]!;
  for (let held = start + 1; held < end; held++) {
    distance[held] = from + step * (total > 0 ? path[held - start]! / total : (time[held]! - time[start]!) / duration);
  }
}

/**
 * Some simulators refresh lap distance far slower than position (LMU: 5 Hz against 100 Hz), so the raw value holds
 * for ~9 m and then jumps. Spreads each held step along the driven path between refreshes, in place.
 */
export function spreadHeldDistance(frames: ReplayFrameSource, samples: ReplaySamples): void {
  const { time, distance, run } = samples;
  let start = 0;
  for (let next = 1; next < time.length; next++) {
    const from = distance[start]!, to = distance[next]!;
    if (run[next] !== run[start] || !Number.isFinite(from)) { start = next; continue; }
    if (to === from) continue;
    if (next - start > 1 && Number.isFinite(to)) spreadStep(frames, samples, start, next);
    start = next;
  }
}

/**
 * 1 where the car's pose was updated. F1 lap data and motion arrive independently: a pose held on a new lap tick is
 * not a stop.
 */
export function flagReplayMotion(frames: ReplayFrameSource, { frame, run }: ReplaySamples): Uint8Array {
  const flags = new Uint8Array(frame.length).fill(1);
  if (frames.simulator !== "f1-2025") return flags;
  const drives = (at: number) => (frames.number(SPEED, at) ?? 0) > 0 && [POSITION_X, POSITION_Z, YAW].every((id) => frames.number(id, at) !== null);
  for (let sample = 1; sample < frame.length - 1; sample++) {
    const previous = frame[sample - 1]!, current = frame[sample]!;
    if (run[sample] !== run[sample - 1] || !drives(current) || !drives(previous)) continue;
    if (POSE.every((id) => frames.number(id, current) === frames.number(id, previous))) flags[sample] = 0;
  }
  return flags;
}

/**
 * Server-side per-segment timing for the segment carousel overlay.
 *
 * Samples (lap fraction, CurrentLap) per lap, interpolates boundary crossings
 * and compares each curated segment against the same segment on the previous
 * lap, valid or not, so invalidated laps still get a comparison.
 */
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveSegmentState, LiveSegmentTiming, LiveSegmentTimingEntry } from "@raceiq/shared/racing/live/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { resolveLapSegments } from "../lap-analysis/insights";

type TrackSegmentsResolver = (gameId: GameId, trackIdentity: string) => Promise<NamedSegment[]>;

let trackSegmentsResolver: TrackSegmentsResolver = async (gameId, trackIdentity) => resolveLapSegments(gameId, trackIdentity);

/** Application assembly supplies the track segments provider, which adds generated turns where no curated segments exist. */
export function registerTrackSegmentsResolver(resolver: TrackSegmentsResolver): void {
  trackSegmentsResolver = resolver;
}

const TRACE_STEP = 1 / 4096;
const TRACE_CAPACITY = Math.ceil(1 / TRACE_STEP) + 4;
const MAX_FRACTION = 1 - 1e-9;
const JOINED_MID_LAP_TOLERANCE = 0.01;
const MIN_REFERENCE_START = 0.02;
const MIN_REFERENCE_END = 0.98;
const ROLL_HOLD_FRACTION = 0.9;
const ROLL_HOLD_SECONDS = 2;
const EARLY_WRAP_MAX_FRAMES = 60;
const LAP_RESET_MIN_SECONDS = 5;
const LAP_RESET_MAX_SECONDS = 1;

/** Monotonic (fraction, time) samples of one lap; the newest sample is kept apart so it never needs to be committed early. */
class LapTrace {
  readonly fractions = new Float64Array(TRACE_CAPACITY);
  readonly times = new Float64Array(TRACE_CAPACITY);
  count = 0;
  headFraction = -1;
  headTime = 0;

  get isEmpty(): boolean {
    return this.headFraction < 0;
  }

  firstFraction(): number {
    return this.count > 0 ? this.fractions[0] : this.headFraction;
  }

  add(fraction: number, time: number): void {
    this.trimTo(fraction, time);
    if (this.headFraction >= 0) {
      const lastCommitted = this.count > 0 ? this.fractions[this.count - 1] : -1;
      if (this.headFraction - lastCommitted >= TRACE_STEP && this.count < TRACE_CAPACITY - 1) {
        this.fractions[this.count] = this.headFraction;
        this.times[this.count] = this.headTime;
        this.count++;
      }
    }
    this.headFraction = fraction;
    this.headTime = time;
  }

  /** Drop samples that are ahead of the given position or clock so rewinds never produce negative spans. */
  trimTo(fraction: number, time: number): void {
    if (this.headFraction >= 0 && (this.headFraction > fraction || this.headTime > time)) this.headFraction = -1;
    while (this.count > 0 && (this.fractions[this.count - 1] > fraction || this.times[this.count - 1] > time)) this.count--;
    if (this.headFraction < 0 && this.count > 0) {
      this.count--;
      this.headFraction = this.fractions[this.count];
      this.headTime = this.times[this.count];
    }
  }

  setEnd(lapTime: number): void {
    this.trimTo(MAX_FRACTION, lapTime);
    this.add(1, lapTime);
  }

  /** Elapsed time at a lap fraction, or null when the trace does not cover it. */
  timeAt(fraction: number): number | null {
    if (this.isEmpty) return null;
    const total = this.count + 1;
    const first = this.fractions[0] ?? this.headFraction;
    if (this.count === 0) {
      if (fraction <= this.headFraction) return this.headFraction - fraction > JOINED_MID_LAP_TOLERANCE ? null : this.headTime * (this.headFraction > 0 ? fraction / this.headFraction : 0);
      return null;
    }
    if (fraction < first) {
      if (first - fraction > JOINED_MID_LAP_TOLERANCE) return null;
      return this.times[0] * (first > 0 ? fraction / first : 0);
    }
    if (fraction > this.headFraction) return null;
    let low = 0;
    let high = total - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.fractionAtIndex(mid) <= fraction) low = mid;
      else high = mid - 1;
    }
    if (low === total - 1) return this.timeAtIndex(low);
    const f0 = this.fractionAtIndex(low);
    const f1 = this.fractionAtIndex(low + 1);
    const t0 = this.timeAtIndex(low);
    const t1 = this.timeAtIndex(low + 1);
    return f1 > f0 ? t0 + (t1 - t0) * ((fraction - f0) / (f1 - f0)) : t0;
  }

  private fractionAtIndex(index: number): number {
    return index < this.count ? this.fractions[index] : this.headFraction;
  }

  private timeAtIndex(index: number): number {
    return index < this.count ? this.times[index] : this.headTime;
  }
}

interface ReferenceLap {
  trace: LapTrace;
  lapTime: number;
  segmentTimes: (number | null)[];
}

/** Section times of the lap that just ended. */
export interface CompletedLapSections {
  /** Native lap counter during that lap. */
  lap: number;
  /** True once the lap detector reported the lap and its official time. */
  confirmed: boolean;
  /** Empty when the lap was not covered from line to line. */
  segmentTimes: readonly (number | null)[];
}

function isWrapping(segment: NamedSegment): boolean {
  return segment.startFrac > segment.endFrac;
}

function span(trace: LapTrace, from: number, to: number): number | null {
  const start = trace.timeAt(from);
  const end = trace.timeAt(to);
  return start === null || end === null ? null : Math.max(0, end - start);
}

export class SegmentTracker {
  private segments: NamedSegment[] = [];
  private identified = false;
  private current = new LapTrace();
  private reference: ReferenceLap | null = null;
  private completed: CompletedLapSections | null = null;
  private awaitingReport = false;
  private pendingClaim: number | null = null;
  private lastLap = 0;
  private prevCurrentLap = 0;
  private lapStarted = false;
  private previousFraction = -1;
  private rollHold = false;
  private earlyWrapFrames = 0;
  private doneTimes: (number | null)[] = [];
  private doneSet: boolean[] = [];
  private carry: (number | null)[] = [];
  private lastTimes: (number | null)[] = [];
  private lastDeltas: (number | null)[] = [];
  private lapNumber = 0;

  /** New session, track or car: forget traces and references. */
  async reset(gameId: GameId, trackIdentity: string): Promise<void> {
    this.resetWithSegments(await trackSegmentsResolver(gameId, trackIdentity));
  }

  /** Replaced by a new object whenever a lap ends or is confirmed. */
  get completedLap(): CompletedLapSections | null {
    return this.completed;
  }

  get trackSegments(): readonly NamedSegment[] {
    return this.segments;
  }

  /** Reset with an explicit segment list (bypasses the track data lookup in tests). */
  resetWithSegments(segments: NamedSegment[]): void {
    this.segments = segments;
    this.identified = true;
    this.current = new LapTrace();
    this.reference = null;
    this.completed = null;
    this.awaitingReport = false;
    this.pendingClaim = null;
    this.lastLap = 0;
    this.prevCurrentLap = 0;
    this.lapStarted = false;
    this.previousFraction = -1;
    this.rollHold = false;
    this.earlyWrapFrames = 0;
    this.lapNumber = 0;
    this.doneTimes = new Array(this.segments.length).fill(null);
    this.doneSet = new Array(this.segments.length).fill(false);
    this.carry = new Array(this.segments.length).fill(null);
    this.lastTimes = new Array(this.segments.length).fill(null);
    this.lastDeltas = new Array(this.segments.length).fill(null);
  }

  /** A lap finished on the detector's authority; its lap time replaces the packet's for the previous-lap reference. */
  onLapComplete(lapTime: number): void {
    if (!this.identified) return;
    if (this.awaitingReport) {
      this.awaitingReport = false;
      if (this.reference) this.claim(this.reference.trace, lapTime);
      if (this.completed) this.completed = this.completedSections(this.completed.lap, true);
      return;
    }
    this.pendingClaim = lapTime;
  }

  feed(packet: TelemetryPacket, lapDistanceM: number | null, trackLengthM: number): LiveSegmentTiming | null {
    if (!this.identified) return null;
    if (this.segments.length === 0) return { status: "unsupported", reason: "no-segments" };
    if (lapDistanceM === null || !Number.isFinite(lapDistanceM) || !(trackLengthM > 0)) {
      return { status: "unsupported", reason: "no-lap-distance" };
    }

    const time = packet.CurrentLap;
    if (!Number.isFinite(time)) return { status: "unsupported", reason: "no-lap-distance" };
    let fraction = Math.min(MAX_FRACTION, Math.max(0, lapDistanceM / trackLengthM));

    const currentLapReset = this.prevCurrentLap > LAP_RESET_MIN_SECONDS && time < LAP_RESET_MAX_SECONDS;
    this.prevCurrentLap = time;
    if (this.lapStarted && (packet.LapNumber > this.lastLap || currentLapReset)) {
      this.rollLap(packet.LastLap);
    }
    this.lastLap = packet.LapNumber;
    this.lapNumber = packet.LapNumber;
    this.lapStarted = true;

    if (this.rollHold) {
      if (fraction > ROLL_HOLD_FRACTION && time < ROLL_HOLD_SECONDS) fraction = 0;
      else this.rollHold = false;
    }

    const prior = this.previousFraction;
    if (prior > ROLL_HOLD_FRACTION && fraction < 1 - ROLL_HOLD_FRACTION && time > LAP_RESET_MIN_SECONDS && this.earlyWrapFrames < EARLY_WRAP_MAX_FRAMES) {
      this.earlyWrapFrames++;
      return this.snapshot(prior, this.current.headTime > time ? this.current.headTime : time);
    }
    this.earlyWrapFrames = 0;

    this.current.add(fraction, time);
    this.previousFraction = fraction;
    return this.snapshot(fraction, time);
  }

  private rollLap(lastLapTime: number): void {
    const trace = this.current;
    const lapTime = lastLapTime > 0 ? lastLapTime : trace.headTime;
    for (let index = 0; index < this.segments.length; index++) {
      const segment = this.segments[index];
      const entered = isWrapping(segment) && this.previousFraction >= segment.startFrac ? trace.timeAt(segment.startFrac) : null;
      this.carry[index] = entered === null ? null : Math.max(0, lapTime - entered);
      if (!isWrapping(segment) && !this.doneSet[index] && this.previousFraction >= segment.startFrac) {
        const start = trace.timeAt(segment.startFrac);
        if (start !== null) this.recordPass(index, Math.max(0, lapTime - start));
      }
      this.doneSet[index] = false;
      this.doneTimes[index] = null;
    }
    const usable = !trace.isEmpty && trace.firstFraction() <= MIN_REFERENCE_START && trace.headFraction >= MIN_REFERENCE_END;
    if (usable) {
      trace.setEnd(lapTime);
      this.claim(trace, this.pendingClaim ?? lapTime);
    } else {
      this.reference = null;
    }
    this.awaitingReport = this.pendingClaim === null;
    this.completed = this.completedSections(this.lastLap, !this.awaitingReport);
    this.current = new LapTrace();
    this.previousFraction = -1;
    this.rollHold = true;
    this.pendingClaim = null;
  }

  private completedSections(lap: number, confirmed: boolean): CompletedLapSections {
    return { lap, confirmed, segmentTimes: this.reference?.segmentTimes ?? [] };
  }

  private recordPass(index: number, timeS: number): void {
    const referenceS = this.reference?.segmentTimes[index] ?? null;
    this.lastTimes[index] = timeS;
    this.lastDeltas[index] = referenceS === null ? null : timeS - referenceS;
  }

  private claim(trace: LapTrace, lapTime: number): void {
    if (!(lapTime > 0)) return;
    if (lapTime > trace.headTime) trace.setEnd(lapTime);
    const segmentTimes = this.segments.map((segment) => {
      if (!isWrapping(segment)) return span(trace, segment.startFrac, segment.endFrac);
      const start = trace.timeAt(segment.startFrac);
      const end = trace.timeAt(segment.endFrac);
      return start === null || end === null ? null : Math.max(0, lapTime - start + end);
    });
    this.reference = { trace, lapTime, segmentTimes };
  }

  private referenceElapsed(index: number, fraction: number): number | null {
    const reference = this.reference;
    if (!reference) return null;
    const segment = this.segments[index];
    const now = reference.trace.timeAt(fraction);
    if (now === null) return null;
    if (isWrapping(segment) && fraction < segment.startFrac) {
      const start = reference.trace.timeAt(segment.startFrac);
      return start === null ? null : Math.max(0, reference.lapTime - start + now);
    }
    const start = reference.trace.timeAt(segment.startFrac);
    return start === null ? null : Math.max(0, now - start);
  }

  private segmentState(index: number, fraction: number): LiveSegmentState {
    const segment = this.segments[index];
    if (!isWrapping(segment)) {
      if (fraction >= segment.endFrac) return "done";
      return fraction >= segment.startFrac ? "active" : "upcoming";
    }
    if (fraction >= segment.startFrac) return "active";
    if (this.carry[index] === null) return "upcoming";
    return fraction < segment.endFrac ? "active" : "done";
  }

  private segmentTime(index: number, state: LiveSegmentState, fraction: number, time: number): number | null {
    if (state === "done") return this.finishedTime(index);
    const segment = this.segments[index];
    if (isWrapping(segment)) return state === "active" ? this.wrappingTime(index, fraction, time) : null;
    this.doneSet[index] = false;
    return state === "active" ? this.elapsedSince(segment.startFrac, time) : null;
  }

  /** Time of a segment behind the car, measured once per pass. */
  private finishedTime(index: number): number | null {
    if (!this.doneSet[index]) {
      const segment = this.segments[index];
      const doneTime = isWrapping(segment) ? this.wrappedTime(index) : span(this.current, segment.startFrac, segment.endFrac);
      this.doneTimes[index] = doneTime;
      this.doneSet[index] = true;
      if (doneTime !== null) this.recordPass(index, doneTime);
    }
    return this.doneTimes[index];
  }

  private wrappedTime(index: number): number | null {
    const carried = this.carry[index];
    const end = this.current.timeAt(this.segments[index].endFrac);
    return carried === null || end === null ? null : carried + end;
  }

  /** Running time of a wrapping segment, before or after the line. */
  private wrappingTime(index: number, fraction: number, time: number): number | null {
    const segment = this.segments[index];
    if (fraction < segment.startFrac) {
      const carried = this.carry[index];
      return carried === null ? null : Math.max(0, carried + time);
    }
    const elapsed = this.elapsedSince(segment.startFrac, time);
    if (elapsed !== null) {
      this.carry[index] = null;
      this.doneSet[index] = false;
    }
    return elapsed;
  }

  private segmentDelta(index: number, state: LiveSegmentState, fraction: number, timeS: number | null): number | null {
    if (timeS === null || state === "upcoming") return null;
    const referenceS = state === "done" ? this.reference?.segmentTimes[index] ?? null : this.referenceElapsed(index, fraction);
    return referenceS === null ? null : timeS - referenceS;
  }

  private snapshot(fraction: number, time: number): LiveSegmentTiming {
    const entries: LiveSegmentTimingEntry[] = new Array(this.segments.length);
    let activeIndex: number | null = null;
    for (let index = 0; index < this.segments.length; index++) {
      const segment = this.segments[index];
      const state = this.segmentState(index, fraction);
      if (state === "active") activeIndex = index;
      const timeS = this.segmentTime(index, state, fraction, time);
      entries[index] = {
        key: String(index),
        name: segment.name,
        type: segment.type,
        ...(segment.number !== undefined ? { number: segment.number } : {}),
        state,
        timeS,
        referenceS: this.reference?.segmentTimes[index] ?? null,
        deltaS: this.segmentDelta(index, state, fraction, timeS),
        lastTimeS: this.lastTimes[index],
        lastDeltaS: this.lastDeltas[index],
      };
    }
    return {
      status: "live",
      lapNumber: this.lapNumber,
      activeIndex,
      referenceLapS: this.reference?.lapTime ?? null,
      segments: entries,
    };
  }

  private elapsedSince(startFraction: number, time: number): number | null {
    const entered = this.current.timeAt(startFraction);
    return entered === null ? null : Math.max(0, time - entered);
  }
}

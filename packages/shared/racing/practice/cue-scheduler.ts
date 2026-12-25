import type { PracticeCornerPlan } from "@raceiq/shared/racing/practice/coaching";

export interface PracticeCueFrame {
  streamId: string;
  sessionId: number;
  sequence: number;
  lapNumber: number;
  fraction: number;
  speedMps: number;
  brake: number;
  observedAtMs: number;
  receivedAtMs: number;
}

export type PracticeCue =
  | { type: "prepare"; plan: PracticeCornerPlan }
  | { type: "beep"; index: 1 | 2 | 3 }
  | { type: "feedback"; plan: PracticeCornerPlan; seconds: number; differenceS: number };

function usablePlan(plan: PracticeCornerPlan | null): plan is PracticeCornerPlan {
  if (!plan || !Number.isFinite(plan.trackLengthM) || plan.trackLengthM <= 100) return false;
  const c = plan.corner;
  if (!Number.isFinite(c.startFrac) || !Number.isFinite(c.endFrac)) return false;
  if (c.startFrac < 0 || c.startFrac >= c.endFrac || c.endFrac > 1) return false;
  if (!Number.isFinite(c.recentMeanTimeS) || c.recentMeanTimeS <= 0) return false;
  return c.referenceBrakeFrac === null || Number.isFinite(c.referenceBrakeFrac)
    && c.referenceBrakeFrac >= 0 && c.referenceBrakeFrac <= c.endFrac;
}

function continuousBoundary(frame: PracticeCueFrame, previous: PracticeCueFrame): boolean {
  const gap = frame.observedAtMs - previous.observedAtMs;
  return frame.lapNumber === previous.lapNumber + 1 && previous.fraction >= 0.9
    && frame.fraction < 0.1 && frame.sequence > previous.sequence && gap > 0 && gap <= 250;
}

function sampleTiming(frame: PracticeCueFrame, previous: PracticeCueFrame): "shared" | "gap" | "continuous" {
  const dt = frame.observedAtMs - previous.observedAtMs;
  const progress = frame.fraction - previous.fraction;
  if (dt === 0 && frame.sequence > previous.sequence && frame.receivedAtMs - previous.receivedAtMs <= 250
    && progress >= -0.001 && progress <= 0.03) return "shared";
  if (frame.sequence < previous.sequence || dt <= 0 || dt > 250 || progress < -0.001 || progress > 0.03) return "gap";
  return "continuous";
}

/** One focus corner per lap. A plan is pinned at the lap boundary and never swapped mid-corner. */
export class PracticeCueScheduler {
  private previous: PracticeCueFrame | null = null;
  private plan: PracticeCornerPlan | null = null;
  private blocked = true;
  private prepared = false;
  private braked = false;
  private entryMs: number | null = null;
  private completed = false;
  private readonly emitted = new Set<number>();
  private armedLap: number | null = null;
  private armedStream: string | null = null;
  private armedSession: number | null = null;
  private recoveryStart: number | null = null;

  get isBlocked(): boolean { return this.blocked; }

  reset(): void {
    this.previous = null;
    this.plan = null;
    this.blocked = true;
    this.prepared = false;
    this.braked = false;
    this.entryMs = null;
    this.completed = false;
    this.emitted.clear();
    this.armedLap = null;
    this.armedStream = null;
    this.armedSession = null;
    this.recoveryStart = null;
  }

  /** Stop cues immediately, retaining the pinned plan for a safe recovery. */
  suspend(): void {
    this.previous = null;
    this.blocked = true;
    this.recoveryStart = null;
  }

  private validFrame(frame: PracticeCueFrame, nowMs: number, latency: number): boolean {
    const numbers = [frame.sequence, frame.sessionId, frame.lapNumber, frame.fraction, frame.speedMps, frame.brake, frame.observedAtMs, frame.receivedAtMs, nowMs, latency];
    return numbers.every(Number.isFinite)
      && frame.sessionId > 0 && frame.lapNumber > 0 && frame.fraction >= 0 && frame.fraction <= 1
      && frame.speedMps >= 0 && frame.brake >= 0 && frame.brake <= 255
      && nowMs >= frame.receivedAtMs && nowMs - frame.receivedAtMs <= 250;
  }

  private armAtBoundary(frame: PracticeCueFrame, previous: PracticeCueFrame, candidate: PracticeCornerPlan | null): void {
    this.plan = continuousBoundary(frame, previous) && usablePlan(candidate) ? candidate : null;
    this.blocked = !this.plan;
    this.armedLap = this.plan ? frame.lapNumber : null;
    this.armedStream = this.plan ? frame.streamId : null;
    this.armedSession = this.plan ? frame.sessionId : null;
    this.recoveryStart = null;
    this.prepared = false;
    this.braked = false;
    this.entryMs = null;
    this.completed = false;
    this.emitted.clear();
  }

  private recover(frame: PracticeCueFrame, previous: PracticeCueFrame, plan: PracticeCornerPlan): void {
    if (!this.blocked || frame.lapNumber !== this.armedLap || frame.speedMps < 3 || frame.brake > 255 * 0.05) return;
    this.recoveryStart ??= previous.observedAtMs;
    const point = plan.corner.referenceBrakeFrac ?? plan.corner.startFrac;
    const secondsToPoint = (point - frame.fraction) * plan.trackLengthM / frame.speedMps;
    if (frame.observedAtMs - this.recoveryStart < 1000 || secondsToPoint <= 8) return;
    this.blocked = false;
    this.prepared = false;
    this.braked = false;
    this.entryMs = null;
    this.completed = false;
    this.emitted.clear();
  }

  private advance(frame: PracticeCueFrame, candidate: PracticeCornerPlan | null): PracticeCueFrame | null {
    const previous = this.previous;
    if (!previous) {
      if (this.plan && !this.matchesArmedFrame(frame)) this.reset();
      this.previous = frame;
      return null;
    }
    if (previous.streamId !== frame.streamId || previous.sessionId !== frame.sessionId) {
      this.reset();
      this.previous = frame;
      return null;
    }
    if (frame.sequence === previous.sequence) return null;
    if (frame.lapNumber !== previous.lapNumber) {
      this.armAtBoundary(frame, previous, candidate);
      this.previous = frame;
      return null;
    }
    const timing = sampleTiming(frame, previous);
    if (timing === "shared") return null;
    this.previous = frame;
    if (timing === "gap") {
      this.blocked = true;
      this.recoveryStart = null;
      return null;
    }
    return previous;
  }

  private matchesArmedFrame(frame: PracticeCueFrame): boolean {
    return frame.streamId === this.armedStream && frame.sessionId === this.armedSession && frame.lapNumber === this.armedLap;
  }

  step(frame: PracticeCueFrame, candidate: PracticeCornerPlan | null, nowMs: number, outputLatencyMs: number): PracticeCue[] {
    if (!this.validFrame(frame, nowMs, outputLatencyMs)) { this.suspend(); return []; }
    const previous = this.advance(frame, candidate);
    const plan = this.plan;
    if (!previous || !plan) return [];
    this.recover(frame, previous, plan);
    if (this.blocked || frame.speedMps < 3) return [];
    return this.cues(frame, previous, plan, outputLatencyMs);
  }

  private countdown(frame: PracticeCueFrame, previous: PracticeCueFrame, plan: PracticeCornerPlan, latency: number): PracticeCue[] {
    const events: PracticeCue[] = [];
    const point = plan.corner.referenceBrakeFrac ?? plan.corner.startFrac;
    const timeTo = (sample: PracticeCueFrame) => (point - sample.fraction) * plan.trackLengthM / sample.speedMps - Math.max(0, Math.min(300, latency)) / 1000;
    const before = previous.speedMps >= 3 ? timeTo(previous) : Infinity;
    const current = timeTo(frame);
    if (!this.prepared && before > 6 && current <= 6 && current > 3) {
      this.prepared = true;
      events.push({ type: "prepare", plan });
    }
    if (this.prepared && frame.brake > 255 * 0.05) this.braked = true;
    if (this.prepared && !this.braked && plan.corner.referenceBrakeFrac !== null) {
      events.push(...this.countdownBeeps(before, current));
    }
    return events;
  }

  private countdownBeeps(before: number, current: number): PracticeCue[] {
    const events: PracticeCue[] = [];
    for (const [index, threshold] of [1, 0.5, 0].entries()) {
      if (!this.emitted.has(index) && before > threshold && current <= threshold && current >= threshold - 0.15) {
        this.emitted.add(index);
        events.push({ type: "beep", index: (index + 1) as 1 | 2 | 3 });
      }
    }
    return events;
  }

  private cornerFeedback(frame: PracticeCueFrame, previous: PracticeCueFrame, plan: PracticeCornerPlan): PracticeCue[] {
    const progress = frame.fraction - previous.fraction;
    if (progress <= 0) return [];
    const crossTime = (boundary: number) => previous.observedAtMs + (frame.observedAtMs - previous.observedAtMs) * (boundary - previous.fraction) / progress;
    if (previous.fraction < plan.corner.startFrac && frame.fraction >= plan.corner.startFrac) this.entryMs = crossTime(plan.corner.startFrac);
    if (this.completed || this.entryMs === null || previous.fraction >= plan.corner.endFrac || frame.fraction < plan.corner.endFrac) return [];
    const seconds = (crossTime(plan.corner.endFrac) - this.entryMs) / 1000;
    this.completed = true;
    return seconds > 0 && Number.isFinite(seconds) ? [{ type: "feedback", plan, seconds, differenceS: seconds - plan.corner.recentMeanTimeS }] : [];
  }

  private cues(frame: PracticeCueFrame, previous: PracticeCueFrame, plan: PracticeCornerPlan, latency: number): PracticeCue[] {
    return [...this.countdown(frame, previous, plan, latency), ...this.cornerFeedback(frame, previous, plan)];
  }
}

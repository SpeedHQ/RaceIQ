import {
  LAP_TIME_LEAD_SEGMENT,
  experimentVoiceSessionId,
  isRaceEngineerDamageSegment,
  isRaceEngineerExperimentSegment,
  isRaceEngineerFlagSegment,
  isRaceEngineerHazardSegment,
  type LiveEngineerDeliveryStatusV3,
  type LiveEngineerVoiceLineMessageV3,
} from "@raceiq/live-engineer-core/contracts/engineer-contracts";

type VoiceLine = LiveEngineerVoiceLineMessageV3;
export type ScheduledRadioLine = VoiceLine & { playbackDeadlineMs: number; chained?: boolean };

/** The latest state of an experiment run; lines about an earlier revision are outdated. */
export interface RadioExperimentRun {
  id: number;
  revision: number;
  ended: boolean;
}

interface RadioLineQueueOptions {
  /** Monotonic milliseconds, used for playback deadlines. */
  now(): number;
  /** Unix milliseconds, compared with the time a line was sent. */
  wallNow(): number;
  report(status: LiveEngineerDeliveryStatusV3): void;
}

const isDamageLine = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerDamageSegment);
const isHazardLine = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerHazardSegment);
/** The driver must hear these now; every other line waits for the sentence being answered. */
export const cutsAnswer = (line: VoiceLine): boolean => line.family === "spotter" || isHazardLine(line);
const isFlagLine = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerFlagSegment);
const isLapTimeLine = (line: VoiceLine): boolean => line.segmentIds.includes(LAP_TIME_LEAD_SEGMENT);
const isExperimentLine = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerExperimentSegment);
const isHoldableLine = (line: VoiceLine): boolean =>
  line.family === "race-engineer" && (isLapTimeLine(line) || isFlagLine(line) || isDamageLine(line));

/** A newer flag says nothing about a waiting lap time, and the other way round, so each replaces only its own kind. */
function replacesWaitingLine(line: VoiceLine, waiting: VoiceLine): boolean {
  if (isDamageLine(waiting) || isExperimentLine(waiting)) return false;
  if (isDamageLine(line)) return true;
  return !isHazardLine(waiting)
    && (isFlagLine(line) || !isFlagLine(waiting))
    && (isLapTimeLine(line) || !isLapTimeLine(waiting));
}

export function deliveryStatus(
  deliveryId: string,
  status: LiveEngineerDeliveryStatusV3["status"],
  reason?: LiveEngineerDeliveryStatusV3["reason"],
): LiveEngineerDeliveryStatusV3 {
  const message: LiveEngineerDeliveryStatusV3 = { type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, status };
  if (reason) message.reason = reason;
  return message;
}

/** Decides which line has the radio channel and which lines wait for it. */
export class RadioLineQueue {
  current: ScheduledRadioLine | null = null;
  private waiting: ScheduledRadioLine[] = [];
  private readonly options: RadioLineQueueOptions;

  constructor(options: RadioLineQueueOptions) {
    this.options = options;
  }

  get hasWaiting(): boolean {
    return this.waiting.length > 0;
  }

  receive(line: VoiceLine): void {
    const { deliveryId } = line;
    if (this.current?.deliveryId === deliveryId || this.waiting.some((waiting) => waiting.deliveryId === deliveryId)) return;
    const remainingMs = line.expiresSessionTimeMs - this.sessionTimeOf(line);
    if (remainingMs <= 0) {
      this.options.report(deliveryStatus(deliveryId, "failed", "expired"));
      return;
    }
    const scheduled = { ...line, playbackDeadlineMs: this.options.now() + remainingMs };
    if (this.current) this.contend(this.current, scheduled);
    else this.current = scheduled;
  }

  /** Frees the channel and gives it to the next waiting line that has not expired. */
  finish(deliveryId: string): void {
    if (this.current?.deliveryId !== deliveryId) return;
    const now = this.options.now();
    const expired = this.waiting.filter((line) => line.playbackDeadlineMs <= now);
    const [next, ...remaining] = this.waiting.filter((line) => line.playbackDeadlineMs > now);
    this.current = next ? { ...next, chained: true } : null;
    this.waiting = remaining;
    for (const line of expired) this.options.report(deliveryStatus(line.deliveryId, "failed", "expired"));
  }

  /** Drops waiting lines the run has moved past. */
  dropOutdatedExperimentLines(run: RadioExperimentRun): void {
    const sessionId = experimentVoiceSessionId(run.id);
    this.supersede(this.takeWaiting((line) => isExperimentLine(line) && line.sessionId === sessionId && (run.ended || line.timelineEpoch < run.revision)));
  }

  clear(): void {
    this.current = null;
    this.waiting = [];
  }

  private sessionTimeOf(line: VoiceLine): number {
    const sinceSentMs = line.sentAtUnixMs === undefined ? 0 : Math.max(0, this.options.wallNow() - line.sentAtUnixMs);
    return (line.issuedSessionTimeMs ?? line.createdSessionTimeMs) + sinceSentMs;
  }

  private contend(current: ScheduledRadioLine, line: ScheduledRadioLine): void {
    if (isExperimentLine(line)) return this.holdExperimentLine(line);
    if (isExperimentLine(current)) return this.yieldExperimentLine(current, line);
    const hazard = isHazardLine(line);
    if (hazard && (current.family === "spotter" || isHazardLine(current))) {
      const outdated = this.takeWaiting(isHazardLine);
      this.waiting.unshift(line);
      this.supersede(outdated);
    } else if (hazard || line.family === "spotter") {
      this.current = line;
      this.options.report(deliveryStatus(current.deliveryId, "preempted", "superseded"));
    } else if (isHoldableLine(line)) {
      const outdated = this.takeWaiting((waiting) => replacesWaitingLine(line, waiting));
      this.waitBeforeExperimentLines(line);
      this.supersede(outdated);
    } else {
      this.supersede([line]);
    }
  }

  private holdExperimentLine(line: ScheduledRadioLine): void {
    const outdated = this.takeWaiting((waiting) => isExperimentLine(waiting) && waiting.sessionId === line.sessionId);
    this.waiting.push(line);
    this.supersede(outdated);
  }

  private yieldExperimentLine(current: ScheduledRadioLine, line: ScheduledRadioLine): void {
    if (isHazardLine(line) || line.family === "spotter") {
      this.current = line;
      this.waiting.push(current);
    } else this.waitBeforeExperimentLines(line);
  }

  /** Experiment lines give way to every other line, so they stay at the back. */
  private waitBeforeExperimentLines(line: ScheduledRadioLine): void {
    const firstExperiment = this.waiting.findIndex(isExperimentLine);
    this.waiting.splice(firstExperiment === -1 ? this.waiting.length : firstExperiment, 0, line);
  }

  private takeWaiting(matches: (line: ScheduledRadioLine) => boolean): ScheduledRadioLine[] {
    const taken = this.waiting.filter(matches);
    this.waiting = this.waiting.filter((line) => !taken.includes(line));
    return taken;
  }

  private supersede(lines: ScheduledRadioLine[]): void {
    for (const line of lines) this.options.report(deliveryStatus(line.deliveryId, "failed", "superseded"));
  }
}

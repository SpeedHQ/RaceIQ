import type { DetectorOwnershipState, DetectorOwnershipTransition, DetectorOwnershipWindow } from "./ordinal-engine";
import { getKunosLapResetEvidence, isKunosCompletedLapReset, isKunosPreLapTimerReset, KUNOS_MIN_COMPLETED_LAP_SECONDS, kunosCrossesLine, kunosFirstPacketIsMidLap, kunosJustPastLine } from "./kunos-policy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { carriedLapFrames, MAX_CARRIED_FRAMES } from "@raceiq/analysis-core/racing/laps/lap-clock";

/** Longest time to wait for the game to report the completed lap's time, on the new lap's clock or on frame time. */
const REPORTED_LAP_TIME_WAIT_SECONDS = 5;

/** Where the car crossed the line in the lap buffer, before the game reset its lap clock. */
interface LineCrossing { index: number; offset: number | null; ordinal: number | null }

/** A completed lap held until the game reports its time; the lap counter only distinguishes a fresh report when it had not advanced yet. */
interface PendingLap { capture: KunosLapCapture; staleLastLap: number; counterAdvanced: boolean; startedAtMs: number }

/** Longest lap clock reading after any frames still on the previous lap's clock. */
function peakLapClock(packets: readonly TelemetryPacket[]): number {
  let peak = 0;
  for (let index = carriedLapFrames(packets)?.count ?? 0; index < packets.length; index++) peak = Math.max(peak, packets[index]!.CurrentLap);
  return peak;
}

/** Lap clock at the line, interpolated between the last frame before it and the first frame past it; null when those frames cannot bracket it. */
function lineCrossingLapClock(before: TelemetryPacket | undefined, after: TelemetryPacket | undefined): number | null {
  if (!before || !after) return null;
  const p0 = before.acc?.acEvo?.normalizedCarPosition, p1 = after.acc?.acEvo?.normalizedCarPosition;
  if (typeof p0 !== "number" || typeof p1 !== "number" || !Number.isFinite(p0) || !Number.isFinite(p1)) return null;
  const c0 = before.CurrentLap, c1 = after.CurrentLap;
  const toLine = 1 - p0, span = toLine + p1;
  if (!(c1 > c0) || toLine < 0 || p1 < 0 || !(span > 0)) return null;
  return c0 + (c1 - c0) * toLine / span;
}

export interface KunosLapCapture {
  processorSessionKey: number;
  packets: TelemetryPacket[];
  trigger?: TelemetryPacket;
  /** First buffered frame past the line, when those frames opened the next lap; `packets` then jumps from the line to `trigger`. */
  nextLapStart?: TelemetryPacket;
  lapNumber: number;
  lapTime: number;
  byteOffset: number | null;
  frameCount: number;
  silent: boolean;
  invalidReason?: string;
}

interface KunosEngineOptions {
  createSession(packet: TelemetryPacket): Promise<void>;
  onSessionStarted?(packet: TelemetryPacket): void | Promise<void>;
  backfillSessionIdentifiers(packet: TelemetryPacket): void | Promise<void>;
  isPitOnly(packets: readonly TelemetryPacket[]): boolean;
  isOpenRoute?(packet: TelemetryPacket): boolean;
  /** The game ended the open-route run on this packet without a lap counter change (AC EVO Time Attack finish). */
  openRouteFinished?(packet: TelemetryPacket): boolean;
  /** Open-route laps follow a road network, where a car reset keeps the run instead of aborting it. */
  isRoadNetwork?(packet: TelemetryPacket): boolean;
  emitLap(capture: KunosLapCapture): Promise<void>;
  now?(): number;
}

/** Instance-local ACC/AC Evo transition and capture state. Host effects remain callbacks. */
export class KunosDetectorEngine {
  private readonly options: KunosEngineOptions;
  private sessionSequence = 0;
  private sessionKey: number | null = null;
  private lapBuffer: TelemetryPacket[] = [];
  private currentLapNumber = -1;
  get openLapNumber(): number | null { return this.currentLapNumber < 0 ? null : this.currentLapNumber; }
  private peakCurrentLap = 0;
  private firstLapIsPartial = false;
  private lastEmittedLapNumber = -1;
  private lapByteOffset: number | null = null;
  private lapFrameCount = 0;
  private currentFeedHasRawOffset = false;
  private currentRawByteOffset: number | null = null;
  private currentRawOrdinal: number | null = null;
  private lapStartOrdinal: number | null = null;
  private currentFeedRawOrdinal: number | null = null;
  private lastActivePacketTime = 0;
  private openRouteActive = false;
  private openRoutePendingFinish = false;
  private openRouteStartNextPacket = false;
  private openRoutePreviousPacket: TelemetryPacket | null = null;
  private ownershipRevision = 0;
  private ownershipWindows: DetectorOwnershipWindow[] = [];
  private ownershipListeners = new Set<(transition: DetectorOwnershipTransition) => void>();
  private pendingOwnershipTransitions: DetectorOwnershipTransition[] = [];
  private lastCandidateOrdinal: number | null = null;
  private ownershipTrackingEnabled = false;
  private pendingLap: PendingLap | null = null;
  /** Where the car last crossed the line in `lapBuffer`, before the game reset its lap clock. */
  private lineCrossing: LineCrossing | null = null;

  constructor(options: KunosEngineOptions) { this.options = options; }
  get isActive(): boolean { return this.sessionKey !== null; }
  getOwnershipState(): DetectorOwnershipState {
    const active = this.lapBuffer.length > 0 || this.openRouteActive
      ? [this.ownershipWindow("provisional")] : [];
    return Object.freeze({
      revision: this.ownershipRevision,
      watermarkOffset: this.lapByteOffset,
      nextWindowStartOffset: this.lapByteOffset,
      windows: Object.freeze([...this.ownershipWindows, ...active]),
    });
  }
  subscribeOwnership(listener: (transition: DetectorOwnershipTransition) => void): () => void {
    this.ownershipTrackingEnabled = true;
    this.ownershipListeners.add(listener);
    return () => this.ownershipListeners.delete(listener);
  }
  drainOwnershipTransitions(): DetectorOwnershipTransition[] {
    const transitions = this.pendingOwnershipTransitions;
    this.pendingOwnershipTransitions = [];
    for (const transition of transitions) {
      for (const listener of this.ownershipListeners) listener(transition);
    }
    return transitions;
  }
  private publishOwnership(kind: DetectorOwnershipTransition["kind"], window: DetectorOwnershipWindow | null): void {
    if (!this.ownershipTrackingEnabled) return;
    this.ownershipRevision++;
    if (window && (kind === "window-finalized" || kind === "final-incomplete")) this.ownershipWindows = [...this.ownershipWindows.slice(-1), window];
    const state = this.getOwnershipState();
    const transition = Object.freeze({ revision: this.ownershipRevision, kind, window, state });
    const previous = this.pendingOwnershipTransitions.at(-1);
    if ((kind === "snapshot" || kind === "auxiliary-watermark") && previous &&
      (previous.kind === "snapshot" || previous.kind === "auxiliary-watermark")) this.pendingOwnershipTransitions.pop();
    if (this.pendingOwnershipTransitions.length >= 256) throw new Error("Kunos ownership transition queue exceeded 256; source ownership consumer is not draining");
    this.pendingOwnershipTransitions.push(transition);
  }
  private ownershipWindow(status: DetectorOwnershipWindow["status"]): DetectorOwnershipWindow {
    const frameCount = this.lapStartOrdinal !== null && this.currentRawOrdinal !== null
      ? Math.max(0, this.currentRawOrdinal - this.lapStartOrdinal + 1) : this.lapFrameCount;
    return Object.freeze({
      revision: this.ownershipRevision + 1, lapNumber: Math.max(0, this.currentLapNumber),
      startOffset: this.lapByteOffset, startOrdinal: this.lapStartOrdinal, frameCount,
      status, trailingContextFrameCount: 0, bounded: true,
    });
  }
  observeSourceRecord(offset: number, _endOffset: number, ordinal: number): void {
    this.ownershipTrackingEnabled = true;
    this.currentRawByteOffset = offset;
    this.currentRawOrdinal = ordinal;
    this.publishSnapshot();
  }
  private publishSnapshot(): void {
    if (this.lapBuffer.length > 0 || this.openRouteActive) this.publishOwnership("snapshot", null);
  }
  setCurrentLapByteOffset(offset: number, rawOrdinal?: number): void {
    this.ownershipTrackingEnabled = true;
    const previousStartOrdinal = this.lapStartOrdinal;
    this.lapByteOffset = offset; this.currentRawByteOffset = offset;
    if (rawOrdinal !== undefined) {
      this.currentRawOrdinal = rawOrdinal;
      this.currentFeedRawOrdinal = rawOrdinal;
      this.lapStartOrdinal = rawOrdinal;
      this.lapFrameCount = 1;
      this.currentFeedHasRawOffset = true;
    } else {
      this.lapFrameCount = 1;
      this.lapStartOrdinal = this.currentRawOrdinal;
    }
    this.pendingOwnershipTransitions = this.pendingOwnershipTransitions.map(transition => {
      if (transition.kind !== "window-start" && transition.kind !== "snapshot") return transition;
      const window = transition.window
        ? Object.freeze({ ...transition.window, startOffset: offset, ...(rawOrdinal === undefined ? {} : { startOrdinal: rawOrdinal, frameCount: 1 }) })
        : null;
      const state = Object.freeze({
        ...transition.state,
        watermarkOffset: offset,
        nextWindowStartOffset: offset,
        windows: Object.freeze(transition.state.windows.map(item =>
          item.status === "provisional" && item.startOrdinal === previousStartOrdinal
            ? Object.freeze({ ...item, startOffset: offset, ...(rawOrdinal === undefined ? {} : { startOrdinal: rawOrdinal, frameCount: 1 }) })
            : item,
        )),
      });
      return Object.freeze({ ...transition, window, state });
    });
    if (this.lapBuffer.length > 0 || this.openRouteActive) this.publishOwnership("window-start", this.ownershipWindow("provisional"));
  }
  shouldCheckpoint(packet: TelemetryPacket): boolean {
    if (this.sessionKey === null) return true;
    if (this.options.isOpenRoute?.(packet)) return this.shouldCheckpointOpenRoute(packet);
    const prev = this.lapBuffer[this.lapBuffer.length - 1];
    if (!prev) return false;
    const evidence = getKunosLapResetEvidence(prev, packet, this.currentLapNumber);
    const candidate = isKunosPreLapTimerReset(prev, evidence) || isKunosCompletedLapReset(prev, evidence) || kunosCrossesLine(prev, packet);
    // A fresh candidate would evict the line-crossing candidate the next lap may start from.
    if (candidate && !this.lineCrossingPending()) this.publishCandidateStart(packet);
    return candidate;
  }
  private shouldCheckpointOpenRoute(packet: TelemetryPacket): boolean {
    const previous = this.openRoutePreviousPacket;
    const timerReset = previous !== null && previous.CurrentLap > 2 && packet.CurrentLap <= 2;
    const validRunning = packet.IsRaceOn === 1 && packet.acc?.isValidLap === true;
    const startCandidate = !this.openRouteActive && validRunning && packet.CurrentLap <= 2
      && (timerReset || previous === null || this.openRouteStartNextPacket);
    if (startCandidate) { this.publishCandidateStart(packet); return true; }
    if (this.openRoutePendingFinish && packet.LastLap > 0) return true;
    const previousTimed = this.lapBuffer[this.lapBuffer.length - 1];
    if (previousTimed && packet.DistanceTraveled < previousTimed.DistanceTraveled - 100) {
      this.publishCandidateStart(packet); return true;
    }
    if (this.openRouteActive && previous !== null && packet.LapNumber > previous.LapNumber) {
      this.publishCandidateStart(packet); return true;
    }
    if (this.openRouteActive && timerReset) { this.publishCandidateStart(packet); return true; }
    return false;
  }
  private lineCrossingPending(): boolean {
    return this.lineCrossing !== null && this.lapBuffer.length - this.lineCrossing.index < MAX_CARRIED_FRAMES;
  }
  private publishCandidateStart(packet: TelemetryPacket): void {
    if (this.currentRawOrdinal !== null && this.currentRawOrdinal === this.lastCandidateOrdinal) return;
    this.lastCandidateOrdinal = this.currentRawOrdinal;
    const window = Object.freeze({
      revision: this.ownershipRevision + 1, lapNumber: Math.max(0, packet.LapNumber),
      startOffset: this.currentRawByteOffset, startOrdinal: this.currentRawOrdinal,
      frameCount: 0, status: "provisional" as const, trailingContextFrameCount: 0,
      bounded: true as const, preparationOnly: true as const,
    });
    this.publishOwnership("candidate-start", window);
  }
  async feed(packet: TelemetryPacket, rawByteOffset?: number, rawOrdinal?: number): Promise<void> {
    if (this.pendingLap) await this.settlePendingLap(packet);
    this.lastActivePacketTime = (this.options.now ?? Date.now)();
    this.recordRawPosition(rawByteOffset, rawOrdinal);
    const rawFrames = rawByteOffset === undefined ? 0 : 1;
    if (this.sessionKey === null) await this.startSession(packet, rawFrames);
    const backfill = this.options.backfillSessionIdentifiers(packet);
    if (backfill) await backfill;
    this.publishSnapshot();
    const closingLap = this.options.isOpenRoute?.(packet) ? this.feedOpenRoute(packet, rawFrames) : this.feedCircuit(packet, rawFrames);
    if (closingLap) await closingLap;
  }
  private recordRawPosition(rawByteOffset: number | undefined, rawOrdinal: number | undefined): void {
    this.currentFeedHasRawOffset = rawByteOffset !== undefined || rawOrdinal !== undefined;
    this.currentFeedRawOrdinal = rawOrdinal ?? this.currentRawOrdinal;
    if (rawOrdinal !== undefined) this.currentRawOrdinal = rawOrdinal;
    if (rawByteOffset === undefined) return;
    if (this.currentRawByteOffset === null) this.lapByteOffset = rawByteOffset;
    this.currentRawByteOffset = rawByteOffset;
    if (this.currentRawOrdinal === null) this.lapFrameCount++;
  }
  private async startSession(packet: TelemetryPacket, rawFrames: number): Promise<void> {
    await this.options.createSession(packet);
    this.sessionKey = ++this.sessionSequence;
    this.currentLapNumber = this.options.isOpenRoute?.(packet) ? 1 : (packet.LapNumber ?? 0) > 0 ? packet.LapNumber! : 1;
    this.firstLapIsPartial = kunosFirstPacketIsMidLap(packet);
    this.startWindowAtCurrentFrame(rawFrames);
    await this.options.onSessionStarted?.(packet);
  }
  private startWindowAtCurrentFrame(rawFrames: number): void {
    this.lapByteOffset = this.currentRawByteOffset; this.lapFrameCount = rawFrames;
    this.lapStartOrdinal = this.currentFeedRawOrdinal;
  }
  private bufferPacket(packet: TelemetryPacket): void { this.lapBuffer.push(packet); this.updatePeak(packet); }
  /** Returns a promise only when this packet ends the run. */
  private feedOpenRoute(packet: TelemetryPacket, rawFrames: number): Promise<void> | undefined {
    const previous = this.openRoutePreviousPacket;
    this.openRoutePreviousPacket = packet;
    const timerReset = previous !== null && previous.CurrentLap > 2 && packet.CurrentLap <= 2;
    if (!this.openRouteActive) {
      this.awaitOpenRouteStart(packet, timerReset || previous === null || this.openRouteStartNextPacket, rawFrames);
      return undefined;
    }
    return this.feedActiveOpenRoute(packet, timerReset, rawFrames);
  }
  private feedActiveOpenRoute(packet: TelemetryPacket, timerReset: boolean, rawFrames: number): Promise<void> | undefined {
    if (this.options.openRouteFinished?.(packet)) return this.finishFrozenOpenRoute();
    if (this.openRoutePendingFinish) return this.feedPendingOpenRouteFinish(packet, rawFrames);
    const previousTimed = this.lapBuffer[this.lapBuffer.length - 1];
    if (previousTimed && this.isOpenRouteReset(previousTimed, packet)) return this.abortOpenRoute(packet, "car reset", rawFrames);
    if (previousTimed && packet.LapNumber > previousTimed.LapNumber) return this.advanceOpenRouteLap(packet);
    if (timerReset) return this.abortOpenRoute(packet, "restarted", rawFrames);
    this.bufferPacket(packet);
    return undefined;
  }
  private awaitOpenRouteStart(packet: TelemetryPacket, armed: boolean, rawFrames: number): void {
    // Frames buffered before the route was recognised opened a circuit window that no run will close.
    if (this.lapBuffer.length > 0) this.publishAbandonedWindow();
    // A restarted activity zeroes the timer while the game is paused; stay armed until the run goes live.
    this.openRouteStartNextPacket = armed && packet.CurrentLap <= 2;
    const validRunning = packet.IsRaceOn === 1 && packet.acc?.isValidLap === true;
    if (!validRunning || !this.openRouteStartNextPacket) {
      this.lapBuffer = [];
      return;
    }
    this.openRouteStartNextPacket = false;
    this.openRouteActive = true;
    this.openRoutePendingFinish = false;
    this.lapBuffer = [packet];
    this.peakCurrentLap = packet.CurrentLap;
    this.startWindowAtCurrentFrame(rawFrames);
    this.publishOwnership("window-start", this.ownershipWindow("provisional"));
  }
  // Road-network routes teleport on a car reset; the lap classifier marks those laps, so a distance drop must not abort the run.
  private isOpenRouteReset(previousTimed: TelemetryPacket, packet: TelemetryPacket): boolean {
    return !this.options.isRoadNetwork?.(packet) && packet.DistanceTraveled < previousTimed.DistanceTraveled - 100;
  }
  private advanceOpenRouteLap(packet: TelemetryPacket): Promise<void> | undefined {
    if (packet.LastLap > 0) return this.finishReportedOpenRoute(packet);
    this.lapBuffer.push(packet);
    this.openRoutePendingFinish = true;
    return undefined;
  }
  private feedPendingOpenRouteFinish(packet: TelemetryPacket, rawFrames: number): Promise<void> | undefined {
    if (packet.LastLap > 0) return this.finishReportedOpenRoute(packet);
    this.excludeCurrentFrame(rawFrames);
    return undefined;
  }
  private excludeCurrentFrame(rawFrames: number): void { this.lapFrameCount = Math.max(0, this.lapFrameCount - rawFrames); }
  /** The run timer froze at the finish, so the lap time is the buffer's peak timer. */
  private async finishFrozenOpenRoute(): Promise<void> {
    await this.emit(false);
    this.openRouteActive = false;
    this.openRoutePendingFinish = false;
  }
  private async finishReportedOpenRoute(packet: TelemetryPacket): Promise<void> {
    await this.emit(false, packet, true);
    this.rearmOpenRoute(packet);
  }
  private async abortOpenRoute(packet: TelemetryPacket, reason: string, rawFrames: number): Promise<void> {
    this.excludeCurrentFrame(rawFrames);
    await this.emit(false, undefined, false, reason);
    this.rearmOpenRoute(packet);
  }
  private rearmOpenRoute(packet: TelemetryPacket): void {
    this.openRouteActive = false;
    this.openRoutePendingFinish = false;
    this.openRouteStartNextPacket = packet.CurrentLap <= 2;
  }
  /** Returns a promise only when this packet completes a lap. */
  private feedCircuit(packet: TelemetryPacket, rawFrames: number): Promise<void> | undefined {
    const prev = this.lapBuffer[this.lapBuffer.length - 1];
    if (!prev) {
      this.openCircuitCapture(packet);
      return undefined;
    }
    const evidence = getKunosLapResetEvidence(prev, packet, this.currentLapNumber);
    if (isKunosPreLapTimerReset(prev, evidence)) {
      this.restartBeforeLap(packet, rawFrames);
      return undefined;
    }
    if (isKunosCompletedLapReset(prev, evidence)) return this.completeCircuitLap(packet, rawFrames);
    if (kunosCrossesLine(prev, packet)) this.markLineCrossing();
    this.bufferPacket(packet);
    return undefined;
  }
  private openCircuitCapture(packet: TelemetryPacket): void {
    // A capture can open just past the line, before the game resets its lap clock. Those frames still
    // read the previous lap's clock; a capture opening seconds after the line reads a short one.
    if (this.firstLapIsPartial && kunosJustPastLine(packet) && packet.CurrentLap >= KUNOS_MIN_COMPLETED_LAP_SECONDS) this.markLineCrossing();
    this.bufferPacket(packet);
    if (this.lapByteOffset !== null) this.publishOwnership("window-start", this.ownershipWindow("provisional"));
  }
  private restartBeforeLap(packet: TelemetryPacket, rawFrames: number): void {
    const abandoned = this.ownershipWindow("incomplete");
    this.publishOwnership("window-abandoned", Object.freeze({
      ...abandoned, frameCount: Math.max(0, abandoned.frameCount - 1),
    }));
    this.lapBuffer = [packet]; this.peakCurrentLap = packet.CurrentLap; this.firstLapIsPartial = false; this.lineCrossing = null;
    this.startWindowAtCurrentFrame(rawFrames);
    this.publishOwnership("window-start", this.ownershipWindow("provisional"));
  }
  private async completeCircuitLap(packet: TelemetryPacket, rawFrames: number): Promise<void> {
    if (this.firstLapIsPartial && this.lineCrossing?.index === 0 && this.carriedFrameCount(packet.LastLap) === this.lapBuffer.length) {
      // Every buffered frame is past the line: this lap starts with them rather than ending.
      this.firstLapIsPartial = false; this.lineCrossing = null;
      this.currentLapNumber = packet.LapNumber > 0 ? packet.LapNumber : 1;
      this.bufferPacket(packet);
      if (this.lapByteOffset !== null) this.publishOwnership("window-start", this.ownershipWindow("provisional"));
      return;
    }
    if (this.firstLapIsPartial && this.isDiscardedOpeningLap()) {
      this.resetCapture(rawFrames); this.bufferPacket(packet);
      this.publishOwnership("window-start", this.ownershipWindow("provisional"));
      return;
    }
    this.firstLapIsPartial = false;
    await this.emit(false, packet);
    this.bufferPacket(packet);
  }
  private isDiscardedOpeningLap(): boolean {
    const distance = (this.lapBuffer[this.lapBuffer.length - 1]?.DistanceTraveled ?? 0) - (this.lapBuffer[0]?.DistanceTraveled ?? 0);
    return distance < 100 || this.options.isPitOnly(this.lapBuffer);
  }
  async flushIncompleteLap(): Promise<void> {
    await this.settlePendingLap();
    if (this.isActive && this.endsAtLineCrossing()) await this.emit(false, undefined, false, undefined, true);
    if (!this.isActive || this.lapBuffer.length < 10) return;
    await this.emit(true);
    this.lapBuffer = []; this.peakCurrentLap = 0;
    this.openRouteActive = false; this.openRoutePendingFinish = false; this.openRouteStartNextPacket = false;
  }
  async flushStaleLap(): Promise<boolean> {
    if (!this.isActive || !this.lastActivePacketTime || (this.options.now ?? Date.now)() - this.lastActivePacketTime < 10_000) return false;
    await this.finalize(); return true;
  }
  async finalize(): Promise<void> {
    await this.settlePendingLap();
    if (this.sessionKey === null) return;
    if (this.endsAtLineCrossing()) await this.emit(false, undefined, false, undefined, true);
    if (this.lapBuffer.length >= 10) await this.emit(true);
    else if (this.lapBuffer.length > 0) {
      this.publishAbandonedWindow();
    }
    this.sessionKey = null; this.lapBuffer = []; this.peakCurrentLap = 0; this.firstLapIsPartial = false; this.lineCrossing = null;
    this.lapByteOffset = null; this.currentRawByteOffset = null; this.lapFrameCount = 0; this.lapStartOrdinal = null;
    this.lastActivePacketTime = 0; this.lastEmittedLapNumber = -1; this.currentLapNumber = -1;
    this.openRouteActive = false; this.openRoutePendingFinish = false; this.openRouteStartNextPacket = false; this.openRoutePreviousPacket = null;
  }
  private resetCapture(rawFrames: number): void {
    if (this.lapBuffer.length > 0) {
      this.publishAbandonedWindow();
    }
    this.lapBuffer = []; this.peakCurrentLap = 0; this.firstLapIsPartial = false; this.lineCrossing = null;
    this.startWindowAtCurrentFrame(rawFrames);
  }
  private publishAbandonedWindow(): void {
    const abandoned = this.ownershipWindow("incomplete");
    if (abandoned.startOffset !== null && abandoned.frameCount > 0) this.publishOwnership("window-abandoned", abandoned);
  }
  private updatePeak(packet: TelemetryPacket): void { if (packet.CurrentLap > this.peakCurrentLap) this.peakCurrentLap = packet.CurrentLap; }
  private markLineCrossing(): void {
    this.lineCrossing = {
      index: this.lapBuffer.length,
      offset: this.currentFeedHasRawOffset ? this.currentRawByteOffset : null,
      ordinal: this.currentFeedHasRawOffset ? this.currentFeedRawOrdinal : null,
    };
  }
  /** A capture ending past the line, before the lap clock reset, still completed the lap. */
  private endsAtLineCrossing(): boolean {
    const crossing = this.lineCrossing;
    if (crossing === null || crossing.index < 10 || this.firstLapIsPartial || this.crossingSuffixLength() === 0) return false;
    const clock = this.crossingLapClock();
    return clock !== null && clock >= KUNOS_MIN_COMPLETED_LAP_SECONDS;
  }
  /** Lap clock at the recorded line crossing, from the frames either side of it. */
  private crossingLapClock(): number | null {
    const crossing = this.lineCrossing;
    if (!crossing || crossing.index < 1) return null;
    return lineCrossingLapClock(this.lapBuffer[crossing.index - 1], this.lapBuffer[crossing.index]);
  }
  private crossingSuffixLength(): number {
    const crossing = this.lineCrossing;
    if (!crossing || (crossing.offset !== null) !== this.currentFeedHasRawOffset
      || (crossing.ordinal !== null) !== (this.lapStartOrdinal !== null)) return 0;
    const count = this.lapBuffer.length - crossing.index;
    return count >= 1 && count <= MAX_CARRIED_FRAMES ? count : 0;
  }
  /**
   * Deliver a lap held for the game's reported time. ACC publishes the completed
   * lap time a few frames after its lap clock resets, so `packet` may carry it.
   * Without a packet the lap is delivered with the time it already has.
   */
  async settlePendingLap(packet?: TelemetryPacket): Promise<void> {
    const pending = this.pendingLap;
    if (!pending) return;
    const reported = packet?.LastLap ?? 0;
    const fresh = reported > 0 && (reported !== pending.staleLastLap ||
      (!pending.counterAdvanced && (packet?.LapNumber ?? 0) > pending.capture.lapNumber));
    if (packet && !fresh && packet.CurrentLap < REPORTED_LAP_TIME_WAIT_SECONDS &&
      !(packet.TimestampMS - pending.startedAtMs >= REPORTED_LAP_TIME_WAIT_SECONDS * 1000)) return;
    this.pendingLap = null;
    await this.options.emitLap(fresh ? { ...pending.capture, lapTime: reported } : pending.capture);
  }
  /**
   * Frames buffered since the car crossed the line, when every one still reads the
   * completed lap's clock past its reported time.
   */
  private carriedFrameCount(lapTime: number | null): number {
    if (lapTime === null) return 0;
    const count = this.crossingSuffixLength();
    for (let index = this.lapBuffer.length - count; index < this.lapBuffer.length; index++) {
      const clock = this.lapBuffer[index]!.CurrentLap;
      if (!(clock > lapTime && clock - lapTime <= 1)) return 0;
    }
    return count;
  }
  private async emit(silent: boolean, trigger?: TelemetryPacket, useReportedTime = false, invalidReason?: string, endAtCrossing = false): Promise<void> {
    const buffered = this.lapBuffer[this.lapBuffer.length - 1]?.LastLap ?? 0;
    const reported = trigger?.LastLap ?? 0;
    const hasReportedTime = reported > 0 && (useReportedTime || reported !== buffered);
    const lapNumber = this.currentLapNumber;
    if (lapNumber === this.lastEmittedLapNumber) return;
    this.lastEmittedLapNumber = lapNumber;
    const awaitingReport = trigger !== undefined && !hasReportedTime;
    const carried = this.carriedAtEmit(endAtCrossing, trigger && hasReportedTime && !useReportedTime ? reported : null, awaitingReport);
    const carriedFrom = carried ? this.lineCrossing : null;
    const crossingClock = carried && (endAtCrossing || awaitingReport) ? this.crossingLapClock() : null;
    this.lineCrossing = null;
    const packets = carried ? this.lapBuffer.slice(0, -carried) : this.lapBuffer;
    const nextLap = carried ? this.lapBuffer.slice(-carried) : [];
    if (trigger) packets.push(trigger);
    const lapTime = hasReportedTime ? reported : carried ? crossingClock ?? peakLapClock(packets) : this.peakCurrentLap;
    const byteOffset = this.lapByteOffset;
    const closing = trigger !== undefined || invalidReason !== undefined;
    const excludesCurrent = closing && this.currentFeedHasRawOffset && this.currentFeedRawOrdinal !== null;
    const frameCount = this.closedFrameCount(closing, excludesCurrent, carried, carriedFrom);
    if (byteOffset !== null && frameCount > 0) {
      this.publishOwnership(silent ? "final-incomplete" : "window-finalized", Object.freeze({
        revision: this.ownershipRevision + 1, lapNumber, startOffset: byteOffset,
        startOrdinal: this.lapStartOrdinal, frameCount, status: silent ? "incomplete" : "final",
        trailingContextFrameCount: excludesCurrent && !carried ? 1 : 0, bounded: true,
      }));
    }
    this.openNextLap(nextLap, lapNumber, carried, carriedFrom, endAtCrossing);
    // An open-route run ends here; the next run's start opens its own window.
    if (trigger && !this.openRouteActive && this.lapByteOffset !== null) this.publishOwnership("window-start", this.ownershipWindow("provisional"));
    const capture: KunosLapCapture = { processorSessionKey: this.sessionKey!, packets, trigger, nextLapStart: nextLap[0], lapNumber, lapTime, byteOffset, frameCount, silent, invalidReason };
    await this.settlePendingLap();
    if (trigger && !hasReportedTime) {
      this.pendingLap = { capture, staleLastLap: reported, counterAdvanced: (trigger.LapNumber ?? 0) > lapNumber, startedAtMs: trigger.TimestampMS };
    } else {
      await this.options.emitLap(capture);
    }
  }
  /** Buffered frames past the line that open the next lap; never the whole buffer. */
  private carriedAtEmit(endAtCrossing: boolean, reportedTime: number | null, awaitingReport: boolean): number {
    // Without a reported time yet, the line crossing's interpolated clock stands in for it.
    const count = endAtCrossing ? this.crossingSuffixLength()
      : reportedTime !== null ? this.carriedFrameCount(reportedTime)
      : awaitingReport ? this.carriedFrameCount(this.crossingLapClock()) : 0;
    return count < this.lapBuffer.length ? count : 0;
  }
  private closedFrameCount(closing: boolean, excludesCurrent: boolean, carried: number, carriedFrom: LineCrossing | null): number {
    const endOrdinal = closing ? this.currentFeedRawOrdinal : this.currentRawOrdinal;
    const excluded = excludesCurrent ? 1 : 0;
    if (this.lapStartOrdinal !== null && endOrdinal !== null) {
      return Math.max(0, (carriedFrom ? carriedFrom.ordinal! : endOrdinal + 1 - excluded) - this.lapStartOrdinal);
    }
    return Math.max(0, this.lapFrameCount - excluded - (this.lapByteOffset === null ? 0 : carried));
  }
  /** Frames past the line open the next lap, though they still read the previous lap's clock. */
  private openNextLap(nextLap: TelemetryPacket[], lapNumber: number, carried: number, carriedFrom: LineCrossing | null, endAtCrossing: boolean): void {
    this.lapBuffer = nextLap; this.peakCurrentLap = 0; this.currentLapNumber = lapNumber + 1;
    this.lapByteOffset = carriedFrom ? carriedFrom.offset : this.currentFeedHasRawOffset ? this.currentRawByteOffset : null;
    this.lapFrameCount = this.currentFeedHasRawOffset ? (endAtCrossing ? 0 : 1) + carried : 0;
    this.lapStartOrdinal = carriedFrom ? carriedFrom.ordinal : this.currentFeedHasRawOffset ? this.currentFeedRawOrdinal : null;
  }
}

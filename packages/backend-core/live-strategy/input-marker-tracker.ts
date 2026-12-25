import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import {
  INPUT_MARKER_REFERENCES,
  inputMarkersSupported,
  type BrakeMarker,
  type InputMarkerReference,
  type InputMarkerReferenceState,
  type LiveInputMarkers,
  type MarkerResult,
  type ThrottleMarker,
} from "@raceiq/shared/racing/live/input-markers";
import { getLapById, getLapMetaForProfileScope } from "../db/lap-read-queries";
import {
  MARKER_MATCH_WINDOW_M,
  MIN_REFERENCE_COVERAGE,
  MarkerExtractor,
  brakeResult,
  countMarkersUpTo,
  extractInputMarkers,
  matchLiveMarker,
  nextMarker,
  reportedLapPosition,
  sampleFromPacket,
  throttleResult,
  type MarkerReferenceLap,
} from "./input-markers";
import { LiveRacingLine, type RacingLineLoader } from "./racing-line-markers";

const LAP_ROLLOVER_DROP_M = 100;
const HISTORY_CANDIDATE_LIMIT = 5;
const PIT_CLASSIFICATIONS: Partial<Record<LapClassification, true>> = { out_lap: true, in_lap: true, pit_lap: true };
const BEST_REFERENCES = ["session-best", "all-time-best"] as const;

export interface MarkerSessionIdentity {
  gameId: GameId;
  trackIdentity: string;
  carIdentity: string;
  routeId?: string | null;
}

export interface MarkerLapEvent {
  packets: TelemetryPacket[];
  lapDistStart: number;
  lapTime: number;
  isValid: boolean;
  classification: LapClassification | null;
}

export type AllTimeBestLoader = (identity: MarkerSessionIdentity, trackLengthM: number) => Promise<MarkerReferenceLap | null>;

interface ReferenceSlot {
  lap: MarkerReferenceLap;
  resolvedBrakes: number;
  resolvedThrottles: number;
  lastBrake: MarkerResult | null;
  lastThrottle: MarkerResult | null;
}

function emptyReferences(): Record<InputMarkerReference, InputMarkerReferenceState | null> {
  return { last: null, "session-best": null, "all-time-best": null, "racing-line": null };
}

function newSlot(lap: MarkerReferenceLap, resolvedBrakes: number, resolvedThrottles: number): ReferenceSlot {
  return { lap, resolvedBrakes, resolvedThrottles, lastBrake: null, lastThrottle: null };
}

function isPitClassification(classification: LapClassification | null): boolean {
  return classification !== null && PIT_CLASSIFICATIONS[classification] === true;
}

function isFasterThan(slot: ReferenceSlot | null, lap: MarkerReferenceLap): boolean {
  return !slot || lap.lapTimeS < slot.lap.lapTimeS;
}

function referenceLapFromEvent(event: MarkerLapEvent, trackLengthM: number): MarkerReferenceLap | null {
  const extracted = extractInputMarkers(event.packets, event.lapDistStart, trackLengthM);
  if (extracted.coverageM < trackLengthM * MIN_REFERENCE_COVERAGE) return null;
  return { lapTimeS: event.lapTime, brakes: extracted.brakes, throttles: extracted.throttles };
}

function hasLapPosition(lapDistanceM: number | null, trackLengthM: number): lapDistanceM is number {
  return lapDistanceM !== null && Number.isFinite(lapDistanceM) && trackLengthM > 0;
}

/** Lap distance of the packet, or null while lap position is not known yet. */
export function markerLapDistanceM(
  packet: TelemetryPacket,
  sectors: LiveSectorData | null,
  trackLengthM: number,
  lapDistStart: number,
): number | null {
  if (!sectors || trackLengthM <= 0) return null;
  const reported = reportedLapPosition(packet, trackLengthM);
  if (reported) return reported.positionM;
  return Number.isFinite(packet.DistanceTraveled) ? packet.DistanceTraveled - lapDistStart : null;
}

export class InputMarkerTracker {
  private identity: MarkerSessionIdentity | null = null;
  private epoch = 0;
  private slots: Record<InputMarkerReference, ReferenceSlot | null> = { last: null, "session-best": null, "all-time-best": null, "racing-line": null };
  private racingLine: LiveRacingLine | null = null;
  private racingLinePending = false;
  private extractor = new MarkerExtractor();
  private previousLapDistanceM: number | null = null;
  private currentLapDistanceM = 0;
  private supported = false;

  private readonly loadAllTimeBest: AllTimeBestLoader | null;
  private readonly isSupported: (gameId: GameId) => boolean;
  private readonly loadRacingLine: RacingLineLoader | null;

  constructor(
    loadAllTimeBest: AllTimeBestLoader | null = null,
    isSupported: (gameId: GameId) => boolean = inputMarkersSupported,
    loadRacingLine: RacingLineLoader | null = null,
  ) {
    this.loadAllTimeBest = loadAllTimeBest;
    this.isSupported = isSupported;
    this.loadRacingLine = loadRacingLine;
  }

  /** Clears every reference, then loads the all-time best and the cached racing line in the background. */
  reset(identity: MarkerSessionIdentity | null, trackLengthM: number): void {
    const epoch = ++this.epoch;
    this.identity = identity;
    this.slots = { last: null, "session-best": null, "all-time-best": null, "racing-line": null };
    this.racingLine = null;
    this.racingLinePending = false;
    this.extractor = new MarkerExtractor();
    this.previousLapDistanceM = null;
    this.currentLapDistanceM = 0;
    this.supported = identity !== null && this.isSupported(identity.gameId);
    if (!identity || !this.supported) return;
    this.requestRacingLine(identity, epoch);
    if (!this.loadAllTimeBest) return;
    void this.loadAllTimeBest(identity, trackLengthM).then(
      (lap) => {
        if (epoch !== this.epoch || !lap) return;
        const current = this.slots["all-time-best"];
        if (current && current.lap.lapTimeS <= lap.lapTimeS) return;
        this.install("all-time-best", lap);
      },
      (error) => console.warn("[InputMarkers] Failed to load all-time best:", error),
    );
  }

  private requestRacingLine(identity: MarkerSessionIdentity, epoch: number): void {
    if (!this.loadRacingLine || this.racingLinePending) return;
    this.racingLinePending = true;
    void this.loadRacingLine(identity.gameId, String(identity.trackIdentity), String(identity.carIdentity), identity.routeId ?? null).then(
      (reference) => {
        if (epoch !== this.epoch) return;
        this.racingLinePending = false;
        if (reference && !this.racingLine) this.racingLine = new LiveRacingLine(reference);
      },
      (error) => {
        if (epoch === this.epoch) this.racingLinePending = false;
        console.warn("[InputMarkers] Failed to load racing line:", error);
      },
    );
  }

  /** Switches the racing-line reference to the free-roam route now being driven. */
  setRoute(routeId: string | null): void {
    if (!this.identity || (this.identity.routeId ?? null) === routeId) return;
    const epoch = ++this.epoch;
    this.identity = { ...this.identity, routeId };
    this.slots = { last: null, "session-best": null, "all-time-best": null, "racing-line": null };
    this.racingLine = null;
    this.racingLinePending = false;
    this.extractor = new MarkerExtractor();
    this.previousLapDistanceM = null;
    this.currentLapDistanceM = 0;
    if (this.supported) this.requestRacingLine(this.identity, epoch);
  }

  onLapComplete(event: MarkerLapEvent, trackLengthM: number): void {
    if (!this.identity || !this.supported) return;
    if (trackLengthM <= 0 || event.lapTime <= 0) return;
    const lap = referenceLapFromEvent(event, trackLengthM);
    if (lap) this.installFromLap(event, lap);
  }

  referenceLap(reference: InputMarkerReference): MarkerReferenceLap | null {
    return this.slots[reference]?.lap ?? null;
  }

  /** Retries the racing line after the lap has been persisted, so the build sees the new lap. */
  onLapSaved(): void {
    if (!this.identity || !this.supported || this.racingLine) return;
    this.requestRacingLine(this.identity, this.epoch);
  }

  private installFromLap(event: MarkerLapEvent, lap: MarkerReferenceLap): void {
    if (!isPitClassification(event.classification)) this.install("last", lap);
    if (!event.isValid || !isPaceLap(event.classification)) return;
    for (const key of BEST_REFERENCES) {
      if (isFasterThan(this.slots[key], lap)) this.install(key, lap);
    }
  }

  /** `lapDistanceM` is null while lap position is not known yet; references then wait. Returns null before a session identity exists. */
  feed(packet: TelemetryPacket, lapDistanceM: number | null, trackLengthM: number): LiveInputMarkers | null {
    if (!this.identity) return null;
    if (!this.supported) return { available: false, references: emptyReferences() };
    if (!hasLapPosition(lapDistanceM, trackLengthM)) {
      this.racingLine?.feed(packet);
      const references = emptyReferences();
      if (this.racingLine) references["racing-line"] = this.racingLine.state();
      return { available: true, references };
    }
    this.advance(packet, lapDistanceM);
    return { available: true, references: this.referenceStates(lapDistanceM, trackLengthM) };
  }

  private advance(packet: TelemetryPacket, lapDistanceM: number): void {
    if (this.previousLapDistanceM !== null && lapDistanceM < this.previousLapDistanceM - LAP_ROLLOVER_DROP_M) this.startLap();
    this.previousLapDistanceM = lapDistanceM;
    this.currentLapDistanceM = lapDistanceM;
    const sample = sampleFromPacket(packet, lapDistanceM);
    if (sample) this.extractor.push(sample);
    this.racingLine?.feed(packet);
  }

  private referenceStates(lapDistanceM: number, trackLengthM: number): Record<InputMarkerReference, InputMarkerReferenceState | null> {
    const references = emptyReferences();
    for (const key of INPUT_MARKER_REFERENCES) {
      const slot = this.slots[key];
      if (slot) references[key] = this.stateFor(slot, lapDistanceM, trackLengthM);
    }
    if (this.racingLine) references["racing-line"] = this.racingLine.state();
    return references;
  }

  private install(key: InputMarkerReference, lap: MarkerReferenceLap): void {
    const limit = this.currentLapDistanceM - MARKER_MATCH_WINDOW_M;
    this.slots[key] = newSlot(lap, countMarkersUpTo(lap.brakes, limit), countMarkersUpTo(lap.throttles, limit));
  }

  private startLap(): void {
    this.extractor = new MarkerExtractor();
    this.racingLine?.startLap();
    for (const key of INPUT_MARKER_REFERENCES) {
      const slot = this.slots[key];
      if (!slot) continue;
      slot.resolvedBrakes = 0;
      slot.resolvedThrottles = 0;
      slot.lastBrake = null;
      slot.lastThrottle = null;
    }
  }

  private stateFor(slot: ReferenceSlot, lapDistanceM: number, trackLengthM: number): InputMarkerReferenceState {
    const limit = lapDistanceM - MARKER_MATCH_WINDOW_M;
    const brakesPassed = countMarkersUpTo(slot.lap.brakes, limit);
    for (; slot.resolvedBrakes < brakesPassed; slot.resolvedBrakes++) {
      const reference: BrakeMarker = slot.lap.brakes[slot.resolvedBrakes]!;
      const live = matchLiveMarker(this.extractor.brakes, reference.lapDistanceM);
      slot.lastBrake = live ? brakeResult(live, reference) : null;
    }
    const throttlesPassed = countMarkersUpTo(slot.lap.throttles, limit);
    for (; slot.resolvedThrottles < throttlesPassed; slot.resolvedThrottles++) {
      const reference: ThrottleMarker = slot.lap.throttles[slot.resolvedThrottles]!;
      const live = matchLiveMarker(this.extractor.throttles, reference.lapDistanceM);
      slot.lastThrottle = live ? throttleResult(live, reference) : null;
    }
    return {
      lapTimeS: slot.lap.lapTimeS,
      nextBrake: nextMarker(slot.lap.brakes, lapDistanceM, trackLengthM),
      nextThrottle: nextMarker(slot.lap.throttles, lapDistanceM, trackLengthM),
      lastBrake: slot.lastBrake,
      lastThrottle: slot.lastThrottle,
      lastSegment: null,
    };
  }
}

/** Saved laps to try, fastest first. */
export interface MarkerLapJob {
  candidates: { id: number; lapTimeS: number }[];
  trackLengthM: number;
}

export type MarkerLapRunner = (job: MarkerLapJob) => Promise<MarkerReferenceLap | null>;

let runMarkerLapJob: MarkerLapRunner = extractSavedMarkerLap;

/** Decoding a saved lap takes up to a second, so the server runs it away from the thread that handles live telemetry. */
export function setMarkerLapRunner(runner: MarkerLapRunner): void {
  runMarkerLapJob = runner;
}

export const loadAllTimeBestMarkerLap: AllTimeBestLoader = async (identity, trackLengthM) => {
  const metas = await getLapMetaForProfileScope(identity.gameId, identity.carIdentity, identity.trackIdentity);
  const candidates = metas
    .filter((lap) => lap.isValid && isPaceLap(lap.classification) && lap.lapTime > 0)
    .sort((a, b) => a.lapTime - b.lapTime)
    .slice(0, HISTORY_CANDIDATE_LIMIT)
    .map(({ id, lapTime }) => ({ id, lapTimeS: lapTime }));
  return candidates.length > 0 ? runMarkerLapJob({ candidates, trackLengthM }) : null;
};

export async function extractSavedMarkerLap({ candidates, trackLengthM }: MarkerLapJob): Promise<MarkerReferenceLap | null> {
  const minCoverageM = trackLengthM > 0 ? trackLengthM * MIN_REFERENCE_COVERAGE : 0;
  for (const { id, lapTimeS } of candidates) {
    const lap = await getLapById(id);
    const first = lap?.telemetry?.[0];
    if (!lap || !first) continue;
    const extracted = extractInputMarkers(lap.telemetry, first.DistanceTraveled, trackLengthM);
    if (extracted.coverageM < minCoverageM) continue;
    return { lapTimeS, brakes: extracted.brakes, throttles: extracted.throttles };
  }
  return null;
}

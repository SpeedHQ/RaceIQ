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
import { getLapById, getPracticeReferenceLaps } from "../db/lap-read-queries";
import { selectPracticeReferences } from "@raceiq/shared/racing/practice/reference";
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
    if (!this.loadRacingLine) return;
    void this.loadRacingLine(identity.gameId, String(identity.trackIdentity), String(identity.carIdentity)).then(
      (reference) => {
        if (epoch === this.epoch && reference && !this.racingLine) this.racingLine = new LiveRacingLine(reference);
      },
      (error) => console.warn("[InputMarkers] Failed to load racing line:", error),
    );
  }

  onLapComplete(event: MarkerLapEvent, trackLengthM: number): void {
    if (!this.identity || !this.supported) return;
    // A session without a built line yet gains one once enough laps exist; each lap retries the load.
    if (!this.racingLine) this.requestRacingLine(this.identity, this.epoch);
    if (trackLengthM <= 0 || event.lapTime <= 0) return;
    const lap = referenceLapFromEvent(event, trackLengthM);
    if (lap) this.installFromLap(event, lap);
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
    if (!hasLapPosition(lapDistanceM, trackLengthM)) return { available: true, references: emptyReferences() };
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

export const loadAllTimeBestMarkerLap: AllTimeBestLoader = async (identity, trackLengthM) => {
  const minCoverageM = trackLengthM > 0 ? trackLengthM * MIN_REFERENCE_COVERAGE : 0;
  const { gameId, carIdentity: carId, trackIdentity: trackId } = identity;
  if (!carId || !trackId || carId === "-1" || trackId === "-1") return null;
  const metas = await getPracticeReferenceLaps(gameId, { carId, trackId });
  const { candidates } = selectPracticeReferences(metas, gameId, trackId, carId);
  const ownedCandidates = candidates.filter((lap) => lap.ownership === "mine").slice(0, HISTORY_CANDIDATE_LIMIT);
  for (const meta of ownedCandidates) {
    const lap = await getLapById(meta.id);
    const first = lap?.telemetry?.[0];
    if (!lap || !first) continue;
    const extracted = extractInputMarkers(lap.telemetry, first.DistanceTraveled, trackLengthM);
    if (extracted.coverageM < minCoverageM) continue;
    return { lapTimeS: meta.lapTime, brakes: extracted.brakes, throttles: extracted.throttles };
  }
  return null;
};

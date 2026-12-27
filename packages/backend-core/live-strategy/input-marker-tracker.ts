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
import { getLapById, getLapMetaById, getLapMetaForProfileScope, getPracticeReferenceLaps } from "../db/lap-read-queries";
import { rankNextPracticeReferences, selectPracticeReferences, type PracticeReferenceCatalog } from "@raceiq/shared/racing/practice/reference";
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
const MAX_PINNED_REFERENCES = 4;
const PRACTICE_REFERENCES = ["next-step", "fastest-local"] as const;
type PracticeMarkerSlot = (typeof PRACTICE_REFERENCES)[number];
type PracticeMarkerLaps = Record<PracticeMarkerSlot, MarkerReferenceLap | null>;
type PracticeMarkerLoader = (identity: MarkerSessionIdentity, trackLengthM: number, liveBest?: number) => Promise<PracticeMarkerLaps>;
type PinnedMarkerLoader = (identity: MarkerSessionIdentity, trackLengthM: number, lapId: number) => Promise<MarkerReferenceLap | null>;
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

function emptyReferences<T>(): Record<InputMarkerReference, T | null> {
  return { last: null, "session-best": null, "all-time-best": null, "racing-line": null, "next-step": null, "fastest-local": null, pinned: null };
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

function sameMarkerScope(left: MarkerSessionIdentity, right: MarkerSessionIdentity): boolean {
  return left.gameId === right.gameId && left.trackIdentity === right.trackIdentity && left.carIdentity === right.carIdentity;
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
  private slots = emptyReferences<ReferenceSlot>();
  private practice = false;
  private practiceRevision = 0;
  private fastestLive: MarkerReferenceLap | null = null;
  private pins = new Map<number, ReferenceSlot>();
  private pendingPins = new Map<number, Promise<boolean>>();
  private racingLine: LiveRacingLine | null = null;
  private racingLinePending = false;
  private extractor = new MarkerExtractor();
  private previousLapDistanceM: number | null = null;
  private currentLapDistanceM = 0;
  private supported = false;

  private readonly loadAllTimeBest: AllTimeBestLoader | null;
  private readonly isSupported: (gameId: GameId) => boolean;
  private readonly loadRacingLine: RacingLineLoader | null;
  private readonly loadPractice: PracticeMarkerLoader | null;
  private readonly loadPin: PinnedMarkerLoader | null;

  constructor(
    loadAllTimeBest: AllTimeBestLoader | null = null,
    isSupported: (gameId: GameId) => boolean = inputMarkersSupported,
    loadRacingLine: RacingLineLoader | null = null,
    loadPractice: PracticeMarkerLoader | null = null,
    loadPin: PinnedMarkerLoader | null = null,
  ) {
    this.loadAllTimeBest = loadAllTimeBest;
    this.isSupported = isSupported;
    this.loadRacingLine = loadRacingLine;
    this.loadPractice = loadPractice;
    this.loadPin = loadPin;
  }

  /** Clears every reference, then loads the all-time best and the cached racing line in the background. */
  reset(identity: MarkerSessionIdentity | null, trackLengthM: number): void {
    const epoch = ++this.epoch;
    this.identity = identity;
    this.slots = emptyReferences();
    this.fastestLive = null;
    this.setPractice(false, trackLengthM);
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
    this.slots = emptyReferences();
    this.fastestLive = null;
    this.setPractice(false, 0);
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
    if (!lap) return;
    this.installFromLap(event, lap, trackLengthM);
  }

  setPractice(enabled: boolean, trackLengthM: number): void {
    enabled = enabled && this.identity?.routeId == null;
    if (enabled === this.practice) return;
    this.practice = enabled;
    this.practiceRevision++;
    if (enabled) {
      this.refreshPractice(trackLengthM);
    } else {
      for (const key of PRACTICE_REFERENCES) this.slots[key] = null;
      this.pins.clear();
      this.pendingPins.clear();
    }
  }

  private refreshPractice(trackLengthM: number): void {
    if (!this.identity || !this.supported || !this.loadPractice) return;
    const revision = ++this.practiceRevision;
    this.slots["next-step"] = null;
    void this.loadPractice(this.identity, trackLengthM, this.fastestLive?.lapTimeS).then((laps) => {
      if (revision !== this.practiceRevision) return;
      for (const key of PRACTICE_REFERENCES) {
        const historical = laps[key];
        const lap = key === "fastest-local" && this.fastestLive && (!historical || this.fastestLive.lapTimeS < historical.lapTimeS)
          ? this.fastestLive : historical;
        if (lap) this.install(key, lap);
        else this.slots[key] = null;
      }
    }, (error) => console.warn("[InputMarkers] Failed to load practice references:", error));
  }

  async requestPinnedReference(requested: MarkerSessionIdentity, trackLengthM: number, id: number): Promise<boolean> {
    const identity = this.identity;
    if (!identity || !this.supported || !this.practice || !this.loadPin || trackLengthM <= 0) return false;
    if (!sameMarkerScope(identity, requested)) return false;
    if (this.pins.has(id)) return true;
    const existing = this.pendingPins.get(id);
    if (existing) return existing;
    if (this.pendingPins.size >= MAX_PINNED_REFERENCES) return false;
    return this.loadPendingPin(this.loadPin(identity, trackLengthM, id), id);
  }

  private loadPendingPin(load: Promise<MarkerReferenceLap | null>, id: number): Promise<boolean> {
    const request: Promise<boolean> = load.then((lap) => {
      if (!lap || this.pendingPins.get(id) !== request) return false;
      this.installPin(id, lap);
      return true;
    }).finally(() => {
      if (this.pendingPins.get(id) === request) this.pendingPins.delete(id);
    });
    this.pendingPins.set(id, request);
    return request;
  }

  private installPin(id: number, lap: MarkerReferenceLap): void {
    if (this.pins.size >= MAX_PINNED_REFERENCES) {
      const oldest = this.pins.keys().next();
      if (!oldest.done) this.pins.delete(oldest.value);
    }
    this.pins.set(id, this.slotFor(lap));
  }

  referenceLap(reference: InputMarkerReference): MarkerReferenceLap | null {
    return this.slots[reference]?.lap ?? null;
  }

  /** Retries the racing line after the lap has been persisted, so the build sees the new lap. */
  onLapSaved(): void {
    if (!this.identity || !this.supported || this.racingLine) return;
    this.requestRacingLine(this.identity, this.epoch);
  }

  private installFromLap(event: MarkerLapEvent, lap: MarkerReferenceLap, trackLengthM: number): void {
    if (!isPitClassification(event.classification)) this.install("last", lap);
    if (!event.isValid || !isPaceLap(event.classification)) return;
    const improvesBest = isFasterThan(this.slots["all-time-best"], lap);
    for (const key of BEST_REFERENCES) {
      if (isFasterThan(this.slots[key], lap)) this.install(key, lap);
    }
    this.recordFastestLive(lap);
    if (this.practice && improvesBest) this.refreshPractice(trackLengthM);
  }

  private recordFastestLive(lap: MarkerReferenceLap): void {
    if (this.fastestLive && lap.lapTimeS >= this.fastestLive.lapTimeS) return;
    this.fastestLive = lap;
    if (this.practice && isFasterThan(this.slots["fastest-local"], lap)) this.install("fastest-local", lap);
  }

  /** `lapDistanceM` is null while lap position is not known yet; references then wait. Returns null before a session identity exists. */
  feed(packet: TelemetryPacket, lapDistanceM: number | null, trackLengthM: number): LiveInputMarkers | null {
    if (!this.identity) return null;
    if (!this.supported) return { available: false, references: emptyReferences() };
    if (!hasLapPosition(lapDistanceM, trackLengthM)) {
      this.racingLine?.feed(packet);
      const references = emptyReferences<InputMarkerReferenceState>();
      if (this.racingLine) references["racing-line"] = this.racingLine.state();
      return { available: true, references };
    }
    this.advance(packet, lapDistanceM);
    return {
      available: true,
      references: this.referenceStates(lapDistanceM, trackLengthM),
      ...(this.practice ? { practiceReferencesAvailable: true } : {}),
      ...(this.pins.size > 0 ? {
        pinnedReferences: Object.fromEntries([...this.pins].map(([id, slot]) => [id, this.stateFor(slot, lapDistanceM, trackLengthM)])),
      } : {}),
    };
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
    const references = emptyReferences<InputMarkerReferenceState>();
    for (const key of INPUT_MARKER_REFERENCES) {
      const slot = this.slots[key];
      if (slot) references[key] = this.stateFor(slot, lapDistanceM, trackLengthM);
    }
    if (this.racingLine) references["racing-line"] = this.racingLine.state();
    return references;
  }

  private install(key: InputMarkerReference, lap: MarkerReferenceLap): void {
    this.slots[key] = this.slotFor(lap);
  }

  private slotFor(lap: MarkerReferenceLap): ReferenceSlot {
    const limit = this.currentLapDistanceM - MARKER_MATCH_WINDOW_M;
    return newSlot(lap, countMarkersUpTo(lap.brakes, limit), countMarkersUpTo(lap.throttles, limit));
  }

  private startLap(): void {
    this.extractor = new MarkerExtractor();
    this.racingLine?.startLap();
    for (const slot of [...Object.values(this.slots), ...this.pins.values()]) {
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

async function getReferenceCatalog(identity: MarkerSessionIdentity) {
  const { gameId, carIdentity: carId, trackIdentity: trackId } = identity;
  if (!carId || !trackId || carId === "-1" || trackId === "-1") return null;
  const metas = await getPracticeReferenceLaps(gameId, { carId, trackId });
  return selectPracticeReferences(metas, gameId, trackId, carId);
}

function loadMarkerLap(id: number, lapTimeS: number, trackLengthM: number): Promise<MarkerReferenceLap | null> {
  return runMarkerLapJob({ candidates: [{ id, lapTimeS }], trackLengthM });
}

export const loadAllTimeBestMarkerLap: AllTimeBestLoader = async (identity, trackLengthM) => {
  // Preserve the pre-existing personal-best lookup for all games and legacy pace laps.
  // Practice-specific eligibility is stricter, but must not change existing references.
  const metas = await getLapMetaForProfileScope(identity.gameId, identity.carIdentity, identity.trackIdentity);
  const candidates = metas
    .filter((lap) => lap.isValid && isPaceLap(lap.classification) && lap.lapTime > 0)
    .sort((a, b) => a.lapTime - b.lapTime)
    .slice(0, HISTORY_CANDIDATE_LIMIT)
    .map(({ id, lapTime }) => ({ id, lapTimeS: lapTime }));
  return candidates.length > 0 ? runMarkerLapJob({ candidates, trackLengthM }) : null;
};

export const loadPracticeMarkerLaps: PracticeMarkerLoader = async (identity, trackLengthM, liveBest) => {
  const catalog = await getReferenceCatalog(identity);
  if (!catalog) return { "next-step": null, "fastest-local": null };
  return loadPracticeMarkerCandidates(catalog, trackLengthM, liveBest, runMarkerLapJob);
};

export async function loadPracticeMarkerCandidates(
  catalog: PracticeReferenceCatalog,
  trackLengthM: number,
  liveBest: number | undefined,
  runner: MarkerLapRunner,
) {
  const best = Math.min(catalog.personalBest?.lapTime ?? Infinity, liveBest ?? Infinity);
  const rankedSteps = Number.isFinite(best) ? rankNextPracticeReferences(catalog.candidates, best, catalog.tolerancePercent) : [];
  const candidatesFor = (laps: PracticeReferenceCatalog["candidates"]) => laps.slice(0, HISTORY_CANDIDATE_LIMIT)
    .map(({ id, lapTime }) => ({ id, lapTimeS: lapTime }));
  const steps = candidatesFor(rankedSteps);
  const fastest = candidatesFor(catalog.candidates);
  const nextMarker = steps.length ? runner({ candidates: steps, trackLengthM }) : null;
  // Reuse the worker only when both ordered fallback lists are identical.
  const sameCandidates = fastest.length === steps.length && fastest.every((lap, i) => lap.id === steps[i]?.id);
  const fastestMarker = sameCandidates ? nextMarker : fastest.length ? runner({ candidates: fastest, trackLengthM }) : null;
  const [next, fast] = await Promise.all([nextMarker, fastestMarker]);
  return { "next-step": next, "fastest-local": fast };
}

export const loadPinnedMarkerLap: PinnedMarkerLoader = async (identity, trackLengthM, lapId) => {
  const meta = await getLapMetaById(lapId);
  if (!meta) return null;
  const { gameId, trackIdentity, carIdentity } = identity;
  const catalog = selectPracticeReferences([meta], gameId, trackIdentity, carIdentity);
  return catalog.fastest ? loadMarkerLap(meta.id, meta.lapTime, trackLengthM) : null;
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

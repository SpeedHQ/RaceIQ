import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { LiveInputMarkers } from "@raceiq/shared/racing/live/input-markers";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveProjection } from "@raceiq/telemetry-core/telemetry/live-projector";
import {
  TELEMETRY_CATALOG_HASH,
  TELEMETRY_CATALOG_SCHEMA_VERSION,
  TELEMETRY_CATALOG_VERSION,
} from "@raceiq/shared/telemetry/catalog/data";
import { TELEMETRY_DERIVATION_VERSION } from "@raceiq/telemetry-core/telemetry/derivations/builtins";
import {
  TELEMETRY_PARSER_VERSIONS,
  TELEMETRY_RESOLVER_VERSION,
} from "@raceiq/shared/telemetry/resolver/versions";
import type { ExclusionScopeLap } from "../experiments/auto-exclude";
import type { DriverAttributionStint, GameIdentityBinding, LapDriverAttribution, NativeDriverActor } from "@raceiq/shared/driver-attribution";


export interface CapturedDriverAttribution {
  stints: DriverAttributionStint[];
  attribution: LapDriverAttribution;
  source: { domain: string; startMs: number; endMs: number };
}

export function currentTelemetryVersionIdentity(gameId: GameId): TelemetryVersionIdentity {
  return {
    catalogVersion: TELEMETRY_CATALOG_VERSION,
    catalogHash: TELEMETRY_CATALOG_HASH,
    catalogSchemaVersion: TELEMETRY_CATALOG_SCHEMA_VERSION,
    parserVersion: TELEMETRY_PARSER_VERSIONS[gameId],
    resolverVersion: TELEMETRY_RESOLVER_VERSION,
    derivationVersion: TELEMETRY_DERIVATION_VERSION,
  };
}
export interface SessionIdentity {
  carId: string;
  trackId: string;
}


export interface CapturedSession {
  carId: string;
  trackId: string;
  gameId: GameId;
  sessionType?: string;
  versionIdentity?: TelemetryVersionIdentity;
  ownership?: SessionOwnership;
  sourceEventId?: string | null;
}

export interface CapturedLap {
  /** Persistence identity. Capturing adapters assign this exactly as DB adapters do. */
  id?: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  rawByteOffset: number | null;
  rawFrameCount: number;
  profileId: number | null;
  tuneId: number | null;
  invalidReason: string | null;
  classification: LapClassification | null;
  sectors: number[] | null;
  nativeSectors?: number[] | null;
  timingSource?: "native" | "derived-boundary" | null;
  /** Populated by parseDump helpers for test assertions only — not present in production. */
  packets?: TelemetryPacket[];
  versionIdentity?: TelemetryVersionIdentity;
  driverAttribution?: CapturedDriverAttribution;
}

export interface PersistedLapBinding {
  sessionId: number;
  lapId: number;
  lapNumber: number;
  startByteOffset: number;
  frameCount: number;
}

export interface TimeAttackRunRecord {
  lapId: number;
  /** Free-roam map key, e.g. `eifel`. */
  map: string;
  routeId: string;
  splitsMs: (number | null)[];
}

export type InsertLapParams = Parameters<DbAdapter["insertLap"]>;

export interface DbAdapter {
  /** Reserve a persisted recording source before its session starts changing; absent when nothing is persisted. */
  tryBeginSourceMutation?(sessionId: number): Promise<boolean>;
  getDriverBindings(actor?: NativeDriverActor | null): Promise<{ revision: number; bindings: GameIdentityBinding[] }>;
  setSessionDriverAttribution(sessionId: number, stints: readonly DriverAttributionStint[]): Promise<void>;
  /** Only a genuine fully drained native source close may publish complete original coverage. */
  finalizeOriginalActivitySource(sessionId: number): Promise<void>;
  resolveAcEvoIdentity?(carName: string, trackName: string, configuration: string): SessionIdentity | undefined | Promise<SessionIdentity | undefined>;
  insertSession(
    carId: string,
    trackId: string,
    gameId: GameId,
    sessionType?: string,
    versionIdentity?: TelemetryVersionIdentity,
    ownership?: SessionOwnership,
    sourceEventId?: string | null,
  ): Promise<number>;
  /** Stores the game's event ID once; a stored value is never replaced. */
  fillSessionSourceEventId?(sessionId: number, sourceEventId: string): Promise<void>;
  /** Stores the session's parked suspension height, replacing an earlier estimate. */
  saveSuspensionIdle?(sessionId: number, idle: SuspensionIdle): Promise<void>;
  insertLap(
    sessionId: number,
    lapNumber: number,
    lapTime: number,
    isValid: boolean,
    rawByteOffset: number | null,
    rawFrameCount: number,
    profileId: number | null,
    tuneId: number | null,
    invalidReason: string | null,
    sectors: number[] | null,
    classification: LapClassification | null,
    versionIdentity?: TelemetryVersionIdentity,
    nativeSectors?: number[] | null,
    timingSource?: "native" | "derived-boundary" | null,
    driverAttribution?: CapturedDriverAttribution,
  ): Promise<number>;
  /** Complete the exact retained provisional row without changing its durable identity. */
  completeProvisionalLap(lapId: number, ...args: InsertLapParams): Promise<number>;
  deleteLap(lapId: number): Promise<void>;
  /** Persist precomputed per-lap fuel/tyre metrics (migration v32 columns).
   *  Called right after insertLap so /lap-metrics is a pure column read and
   *  never has to decode telemetry on first open. */
  setLapMetrics(lapId: number, fuelPerLap: number | null, tyreWear: number | null, tyreCompound: string): Promise<void>;
  updateLapCarSetup(lapId: number, carSetup: object | null): Promise<void>;
  getLaps(gameId: GameId, limit: number): Promise<LapMeta[]>;
  updateSessionRawFile(sessionId: number, rawFile: string, lapDetectorVersion: string, sparseCapture?: boolean): Promise<void>;
  updateSessionCarTrack(sessionId: number, carId: string, trackId: string): Promise<void>;
  correctProvisionalAcEvoSessionType?(sessionId: number, provisionalType: string | null, sessionType: string): Promise<void>;
  /** AC EVO free-roam Time Attack run saved as `lapId` (docs/plans/ac-evo-time-attack-contract.md). */
  insertTimeAttackRun?(run: TimeAttackRunRecord): Promise<void>;
  getTuneAssignment(gameId: GameId, carId: string, trackId: string): Promise<{ carId: string; trackId: string; tuneId: number; tuneName: string } | null>;
  /** Auto-exclude fastest-5 curation (packages/experiments/auto-exclude.ts). */
  getLapsForExclusionScope(experimentId: number, tuneId: number): Promise<ExclusionScopeLap[]>;
  setLapAutoExclusion(lapId: number, excluded: boolean): Promise<void>;
  getLapExperimentScope(lapId: number): Promise<{ experimentId: number | null; tuneId: number | null }>;
}

/**
 * Pluggable session recorder — wraps the raw binary dump file pipeline uses
 * to replay sessions later. Real impl writes to `<DATA_DIR>/sessions/<game>/`.
 * Null impl no-ops so tests re-feeding dumps don't duplicate the recording
 * back to disk.
 *
 * `epoch` bumps on each successful `start()` so the pipeline can detect a
 * session rotation triggered inside `detector.feed` (packet landed on the
 * old recorder, a new session opened, need to re-write the packet).
 */
export interface SessionRecorderAdapter {
  readonly active: boolean;
  readonly path: string | null;
  readonly epoch: number;
  start(gameId: GameId): void;
  writeMetaFrame(): void;
  writeRecord(buf: Buffer, frameTimeMs?: number): void;
  requestFullCheckpoint?(): void;
  writeRawCaptureBytes(buf: Buffer): void;
  writeSegmentBoundary(): void;
  getCurrentByteOffset(): number;
  flush(): void;
  stop(): Promise<void>;
}

export interface LiveTelemetryPublication {
  packet: TelemetryPacket;
  sectors?: LiveSectorData | null;
  pit?: LivePitData | null;
  liveIssues?: TuneIssue[];
  inputMarkers?: LiveInputMarkers | null;
  projection?: LiveProjection;
}

export interface WsAdapter {
  /** Show a frame ahead of its processing; it must not count as a processed packet. */
  publishPreview?(projection: LiveProjection): void;
  /** Legacy packet capture hook retained for callers/tests. */
  broadcast(packet: TelemetryPacket, sectors?: LiveSectorData | null, pit?: LivePitData | null, liveIssues?: TuneIssue[], inputMarkers?: LiveInputMarkers | null): void;
  readonly wantsDevTelemetry?: boolean;
  readonly wantsDevState: boolean;
  stageDevTelemetry(packet: TelemetryPacket): void;
  publishTelemetry(publication: LiveTelemetryPublication): void;
  broadcastNotification(event: Record<string, unknown>): void;
  broadcastDevState(state: Record<string, unknown>): void;
}

/** Captures insertSession/insertLap calls in-memory. Used in tests via parseDump. */
export class CapturingDbAdapter implements DbAdapter {
  readonly sessions: CapturedSession[] = [];
  readonly laps: CapturedLap[] = [];
  private _sessionId = 0;
  private _lapId = 0;
  private readonly _lapIds: number[] = [];
  readonly finalizedOriginalActivities: number[] = [];
  readonly sessionAttribution = new Map<number, readonly DriverAttributionStint[]>();
  driverBindings: { revision: number; bindings: GameIdentityBinding[] } = { revision: 0, bindings: [] };
  getDriverBindings(): Promise<{ revision: number; bindings: GameIdentityBinding[] }> {
    return Promise.resolve(this.driverBindings);
  }
  setSessionDriverAttribution(sessionId: number, stints: readonly DriverAttributionStint[]): Promise<void> {
    this.sessionAttribution.set(sessionId, structuredClone(stints));
    return Promise.resolve();
  }
  finalizeOriginalActivitySource(sessionId: number): Promise<void> {
    this.finalizedOriginalActivities.push(sessionId);
    return Promise.resolve();
  }

  insertSession(carId: string, trackId: string, gameId: GameId, sessionType?: string, versionIdentity?: TelemetryVersionIdentity, ownership?: SessionOwnership, sourceEventId?: string | null): Promise<number> {
    this.sessions.push({ carId, trackId, gameId, sessionType, versionIdentity, ownership, sourceEventId });
    return Promise.resolve(++this._sessionId);
  }

  // fallow-ignore-next-line unused-class-member -- implements the optional DbAdapter method
  fillSessionSourceEventId(sessionId: number, sourceEventId: string): Promise<void> {
    const session = this.sessions[sessionId - 1];
    if (session) session.sourceEventId ??= sourceEventId;
    return Promise.resolve();
  }

  insertLap(...args: InsertLapParams): Promise<number> {
    const [sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectors, classification, versionIdentity, nativeSectors, timingSource, driverAttribution] = args;
    const id = ++this._lapId;
    this.laps.push({ id, sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, classification, sectors, nativeSectors, versionIdentity, timingSource, driverAttribution });
    this._lapIds.push(id);
    return Promise.resolve(id);
  }

  completeProvisionalLap(lapId: number, ...args: InsertLapParams): Promise<number> {
    const index = this._lapIds.indexOf(lapId);
    const existing = this.laps[index];
    const [sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectors, classification, versionIdentity, nativeSectors, timingSource, driverAttribution] = args;
    if (!existing || existing.sessionId !== sessionId || existing.lapNumber !== lapNumber ||
      existing.rawByteOffset !== rawByteOffset || existing.rawFrameCount > rawFrameCount || existing.isValid) {
      return Promise.reject(new Error("Provisional lap source window changed"));
    }
    this.laps[index] = { id: lapId, sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId,
      tuneId, invalidReason, classification, sectors, nativeSectors, versionIdentity, timingSource, driverAttribution };
    return Promise.resolve(lapId);
  }
  /** Resolve the retained raw window for a saved replay identity, including provisional deletions. */
  getCapturedLap(lapId: number): CapturedLap | undefined {
    const index = this._lapIds.indexOf(lapId);
    return index < 0 ? undefined : this.laps[index];
  }
  async correctProvisionalAcEvoSessionType(sessionId: number, provisionalType: string | null, sessionType: string): Promise<void> {
    const session = this.sessions[sessionId - 1];
    if (session?.gameId === "ac-evo" && (session.sessionType ?? null) === provisionalType) {
      session.sessionType = sessionType;
    }
  }

  readonly timeAttackRuns: TimeAttackRunRecord[] = [];
  async insertTimeAttackRun(run: TimeAttackRunRecord): Promise<void> {
    this.timeAttackRuns.push(run);
  }

  readonly lapMetrics: { lapId: number; fuelPerLap: number | null; tyreWear: number | null; tyreCompound: string }[] = [];
  setLapMetrics(lapId: number, fuelPerLap: number | null, tyreWear: number | null, tyreCompound: string): Promise<void> {
    this.lapMetrics.push({ lapId, fuelPerLap, tyreWear, tyreCompound });
    return Promise.resolve();
  }
  updateLapCarSetup(_lapId: number, _carSetup: object | null): Promise<void> {
    return Promise.resolve();
  }
  deleteLap(lapId: number): Promise<void> {
    const index = this._lapIds.indexOf(lapId);
    if (index >= 0) {
      this._lapIds.splice(index, 1);
      this.laps.splice(index, 1);
    }
    return Promise.resolve();
  }

  getLaps(_gameId: GameId, _limit: number): Promise<LapMeta[]> {
    return Promise.resolve([]);
  }

  updateSessionRawFile(_sessionId: number, _rawFile: string, _lapDetectorVersion: string): Promise<void> {
    return Promise.resolve();
  }

  updateSessionCarTrack(sessionId: number, carId: string, trackId: string): Promise<void> {
    const session = this.sessions[sessionId - 1];
    if (session) {
      session.carId = carId;
      session.trackId = trackId;
    }
    return Promise.resolve();
  }

  getTuneAssignment(_gameId: GameId, _carId: string, _trackId: string): Promise<{ carId: string; trackId: string; tuneId: number; tuneName: string } | null> {
    return Promise.resolve(null);
  }

  readonly exclusionWrites: { lapId: number; excluded: boolean }[] = [];
  getLapsForExclusionScope(_experimentId: number, _tuneId: number): Promise<ExclusionScopeLap[]> {
    return Promise.resolve([]);
  }
  setLapAutoExclusion(lapId: number, excluded: boolean): Promise<void> {
    this.exclusionWrites.push({ lapId, excluded });
    return Promise.resolve();
  }
  getLapExperimentScope(_lapId: number): Promise<{ experimentId: number | null; tuneId: number | null }> {
    return Promise.resolve({ experimentId: null, tuneId: null });
  }
}

/** No-op WebSocket adapter. Used in tests. */
export class NullWsAdapter implements WsAdapter {
  readonly wantsDevTelemetry = false;
  readonly wantsDevState = false;
  broadcast(_packet: TelemetryPacket, _sectors?: LiveSectorData | null, _pit?: LivePitData | null, _liveIssues?: TuneIssue[], _inputMarkers?: LiveInputMarkers | null): void {}
  stageDevTelemetry(_packet: TelemetryPacket): void {}
  publishTelemetry(_publication: LiveTelemetryPublication): void {}
  broadcastNotification(_event: Record<string, unknown>): void {}
  broadcastDevState(_state: Record<string, unknown>): void {}
}

/** No-op database adapter. Used in benchmarks and tests that don't need DB output. */
export class NullDbAdapter implements DbAdapter {
  getDriverBindings(): Promise<{ revision: number; bindings: GameIdentityBinding[] }> { return Promise.resolve({ revision: 0, bindings: [] }); }
  setSessionDriverAttribution(_sessionId: number, _stints: readonly DriverAttributionStint[]): Promise<void> { return Promise.resolve(); }
  finalizeOriginalActivitySource(_sessionId: number): Promise<void> { return Promise.resolve(); }
  insertSession(_carId: string, _trackId: string, _gameId: GameId, _sessionType?: string, _versionIdentity?: TelemetryVersionIdentity, _ownership?: SessionOwnership): Promise<number> {
    return Promise.resolve(1);
  }
  insertLap(..._args: InsertLapParams): Promise<number> {
    return Promise.resolve(1);
  }
  completeProvisionalLap(lapId: number, ..._args: InsertLapParams): Promise<number> {
    return Promise.resolve(lapId);
  }
  setLapMetrics(_lapId: number, _fuelPerLap: number | null, _tyreWear: number | null, _tyreCompound: string): Promise<void> {
    return Promise.resolve();
  }
  deleteLap(_lapId: number): Promise<void> {
    return Promise.resolve();
  }
  getLaps(_gameId: GameId, _limit: number): Promise<LapMeta[]> {
    return Promise.resolve([]);
  }
  updateLapCarSetup(_lapId: number, _carSetup: object | null): Promise<void> {
    return Promise.resolve();
  }
  updateSessionRawFile(_sessionId: number, _rawFile: string, _lapDetectorVersion: string): Promise<void> {
    return Promise.resolve();
  }
  updateSessionCarTrack(_sessionId: number, _carId: string, _trackId: string): Promise<void> {
    return Promise.resolve();
  }
  getTuneAssignment(_gameId: GameId, _carId: string, _trackId: string): Promise<{ carId: string; trackId: string; tuneId: number; tuneName: string } | null> {
    return Promise.resolve(null);
  }
  getLapsForExclusionScope(_experimentId: number, _tuneId: number): Promise<ExclusionScopeLap[]> {
    return Promise.resolve([]);
  }
  setLapAutoExclusion(_lapId: number, _excluded: boolean): Promise<void> {
    return Promise.resolve();
  }
  getLapExperimentScope(_lapId: number): Promise<{ experimentId: number | null; tuneId: number | null }> {
    return Promise.resolve({ experimentId: null, tuneId: null });
  }
}


/** No-op session recorder — used in tests/benchmarks that re-feed recorded dumps. */
export class NullSessionRecorderAdapter implements SessionRecorderAdapter {
  get active(): boolean { return false; }
  get path(): string | null { return null; }
  get epoch(): number { return 0; }
  start(_gameId: GameId): void {}
  writeMetaFrame(): void {}
  requestFullCheckpoint(): void {}
  writeRawCaptureBytes(_buf: Buffer): void {}
  writeRecord(_buf: Buffer, _frameTimeMs?: number): void {}

  writeSegmentBoundary(): void {}
  getCurrentByteOffset(): number { return 0; }
  flush(): void {}
  async stop(): Promise<void> {}
}
/** Capturing WebSocket adapter that records all events. Used in tests. */
export class CapturingWsAdapter implements WsAdapter {
  readonly broadcastedPackets: Array<{ packet: TelemetryPacket; sectors?: LiveSectorData | null; pit?: LivePitData | null; liveIssues?: TuneIssue[]; inputMarkers?: LiveInputMarkers | null }> = [];
  readonly broadcastedNotifications: Record<string, unknown>[] = [];
  readonly broadcastedDevStates: Record<string, unknown>[] = [];
  readonly stagedDevTelemetry: TelemetryPacket[] = [];
  private readonly capturePackets: boolean;
  readonly wantsDevTelemetry = true;
  readonly wantsDevState = true;
  constructor(capturePackets = true) { this.capturePackets = capturePackets; }
  broadcast(packet: TelemetryPacket, sectors?: LiveSectorData | null, pit?: LivePitData | null, liveIssues?: TuneIssue[], inputMarkers?: LiveInputMarkers | null): void {
    if (this.capturePackets) this.broadcastedPackets.push({ packet, sectors, pit, liveIssues, inputMarkers });
  }
  stageDevTelemetry(packet: TelemetryPacket): void { this.stagedDevTelemetry.push(packet); }
  publishTelemetry(publication: LiveTelemetryPublication): void {
    this.broadcast(publication.packet, publication.sectors, publication.pit, publication.liveIssues, publication.inputMarkers);
  }
  broadcastNotification(event: Record<string, unknown>): void { this.broadcastedNotifications.push(event); }
  broadcastDevState(state: Record<string, unknown>): void { this.broadcastedDevStates.push(state); }
}

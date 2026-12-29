import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import { acEvoCarId, acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { getAMS2DiscoveredCarName, getAMS2DiscoveredTrackName } from "@raceiq/game-ams2-metadata/index";
import { createFrameReplay, type importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { DirectSessionRecorderAdapter, type DirectCaptureRecording } from "@raceiq/backend-core/session-capture/direct-recorder";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { SparseSessionRecorderAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { currentTelemetryVersionIdentity, NullDbAdapter, NullWsAdapter, type DbAdapter, type TimeAttackRunRecord } from "@raceiq/game-sdk/telemetry/pipeline-ports";

export interface ReplaySession extends TelemetryVersionIdentity {
  id: number; gameId: GameId; carId: string; trackId: string; sessionType: string | null; sourceEventId: string | null; eventBoundary: null; ownership: SessionOwnership;
  rawFile: string | null; lapDetectorVersion: string | null; captureManifestFile: string | null; captureFormatVersion: number | null;
}
export interface ReplayLap extends TelemetryVersionIdentity {
  id: number; sessionId: number; lapNumber: number; lapTime: number; isValid: boolean; rawByteOffset: number | null; rawFrameCount: number;
  profileId: number | null; tuneId: number | null; invalidReason: string | null; sectorTimes: number[] | null; classification: LapClassification | null;
  fuelPerLap?: number | null; tyreWear?: number | null; tyreCompound?: string; carSetup?: string | null; sourceFrameStart?: number;
  timeAttackRun?: Omit<TimeAttackRunRecord, "lapId">;
}
export interface ReplayCar { gameId: GameId; carId: string; name: string }
export interface ReplayTrack { gameId: GameId; trackId: string; name: string; trackName?: string; trackConfiguration?: string }

class SeedReplay extends NullDbAdapter {
  readonly sessions: ReplaySession[] = [];
  readonly sessionIds = new Set<number>();
  readonly laps = new Map<number, ReplayLap>();
  readonly cars = new Map<string, ReplayCar>();
  readonly tracks = new Map<string, ReplayTrack>();
  readonly recorder: SparseSessionRecorderAdapter;
  private readonly captures = new Map<number, DirectCaptureRecording>();
  private nextLap = 1;
  private continuing = false;

  constructor(retained: boolean) {
    super();
    this.recorder = retained ? new DirectSessionRecorderAdapter("mine", {
      opponentRetentionOverride: "retained", deferOpponentIndexEnqueue: true,
      writerOptions: { maxQueuedBytes: 16 * 1024 * 1024 + 12 },
      preparedLap: (binding, start) => { this.laps.get(binding.lapId)!.sourceFrameStart = start; },
    }) : new SparseSessionRecorderAdapter("mine", {}, "offline");
  }
  continueSessionOnNextInsert() { this.continuing = true; }
  resolveAcEvoIdentity(carName: string, trackName: string, configuration: string) {
    const carId = acEvoCarId(carName), name = trackName.trim(), trackConfiguration = configuration.trim();
    const trackId = name ? acEvoTrackId(name, trackConfiguration) : "";
    if (carId) this.cars.set(carId, { gameId: "ac-evo", carId, name: carId });
    if (trackId) this.tracks.set(trackId, { gameId: "ac-evo", trackId, name, trackName: name, trackConfiguration });
    return carId && trackId ? { carId, trackId } : undefined;
  }
  override async insertSession(...[carId, trackId, gameId, sessionType, identity, ownership, sourceEventId]: Parameters<DbAdapter["insertSession"]>) {
    if (gameId === "ams2") {
      const car = getAMS2DiscoveredCarName(carId), track = getAMS2DiscoveredTrackName(trackId);
      if (car) this.cars.set(carId, { gameId, carId, name: car });
      if (track) this.tracks.set(trackId, { gameId, trackId, name: track });
    }
    if (this.continuing) {
      this.continuing = false;
      const session = this.sessions.at(-1)!;
      if (session.gameId !== gameId) throw new Error("Cannot continue a session across games");
      await this.updateSessionCarTrack(session.id, carId, trackId);
      if (sourceEventId) await this.fillSessionSourceEventId(session.id, sourceEventId);
      return session.id;
    }
    const id = this.sessions.length + 1;
    this.sessions.push({ ...(identity ?? currentTelemetryVersionIdentity(gameId)), id, carId, trackId, gameId, sessionType: sessionType ?? null, sourceEventId: sourceEventId ?? null, eventBoundary: null,
      ownership: ownership ?? "mine", rawFile: null, captureManifestFile: null, captureFormatVersion: null, lapDetectorVersion: null });
    this.sessionIds.add(id);
    return id;
  }
  override async updateSessionRawFile(id: number, rawFile: string, lapDetectorVersion: string, sparse = false) {
    const session = this.sessions[id - 1]!;
    Object.assign(session, { rawFile, lapDetectorVersion, captureFormatVersion: sparse ? 1 : null });
    if (this.recorder instanceof DirectSessionRecorderAdapter && this.recorder.capture) {
      session.captureManifestFile = rawFile;
      this.captures.set(id, this.recorder.capture);
    }
  }
  override async updateSessionCarTrack(id: number, carId: string, trackId: string) { Object.assign(this.sessions[id - 1]!, { carId, trackId }); }
  async fillSessionSourceEventId(id: number, sourceEventId: string) {
    this.sessions[id - 1]!.sourceEventId ??= sourceEventId;
  }
  async correctProvisionalAcEvoSessionType(id: number, provisional: string | null, sessionType: string) {
    const session = this.sessions[id - 1]!;
    if (session.gameId === "ac-evo" && session.sessionType === provisional) session.sessionType = sessionType;
  }
  override async insertLap(...[sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectorTimes, classification, identity]: Parameters<DbAdapter["insertLap"]>) {
    const id = this.nextLap++;
    const { catalogVersion, catalogHash, catalogSchemaVersion, parserVersion, resolverVersion, derivationVersion } = identity ?? this.sessions[sessionId - 1]!;
    this.laps.set(id, { catalogVersion, catalogHash, catalogSchemaVersion, parserVersion, resolverVersion, derivationVersion,
      id, sessionId, lapNumber, lapTime, isValid, rawByteOffset, rawFrameCount, profileId, tuneId, invalidReason, sectorTimes, classification });
    if (rawByteOffset !== null) this.captures.get(sessionId)?.bindLap({ sessionId, lapId: id, lapNumber, startByteOffset: rawByteOffset, frameCount: rawFrameCount });
    return id;
  }
  override async deleteLap(id: number) {
    const lap = this.laps.get(id);
    if (lap) this.captures.get(lap.sessionId)?.invalidateLap(id);
    this.laps.delete(id);
  }
  override async setLapMetrics(id: number, fuelPerLap: number | null, tyreWear: number | null, tyreCompound: string) { Object.assign(this.laps.get(id)!, { fuelPerLap, tyreWear, tyreCompound }); }
  override async updateLapCarSetup(id: number, setup: object | null) { this.laps.get(id)!.carSetup = setup ? JSON.stringify(setup) : null; }
  async insertTimeAttackRun({ lapId, ...run }: TimeAttackRunRecord) { this.laps.get(lapId)!.timeAttackRun = run; }
}

/** `maxLaps` stops the replay once that many laps are saved, dropping the remainder of the recording. */
export async function replaySeedFrames(frames: Parameters<typeof importSessionFrames>[0], gameId: GameId, retained = false, maxLaps?: number) {
  const capture = new SeedReplay(retained);
  const pipeline = new LiveTelemetryPipeline(capture, new NullWsAdapter(), { prepareOnly: true, bypassPacketRateFilter: true,
    skipHistorySeeding: true, skipDevState: true, enqueueSessionCaptureSplits: false, recorder: capture.recorder });
  const replay = createFrameReplay(gameId);
  let packetCount = 0;
  try {
    for await (const frame of frames) {
      if (await replay(frame, packetCount, pipeline, capture)) packetCount++;
      if (retained) await pipeline.drainSessionRecorderWrites();
      if (maxLaps !== undefined && capture.laps.size >= maxLaps) break;
    }
    if (maxLaps === undefined || capture.laps.size < maxLaps) await pipeline.flushIncompleteLap();
  } finally {
    await pipeline.flushSessionRecorder();
  }
  return { capture, packetCount };
}

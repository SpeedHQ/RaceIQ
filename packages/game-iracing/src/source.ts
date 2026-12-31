import { requireHostPort, type GameHostPorts, type GameIngestPort } from "@raceiq/game-sdk/games/host-ports";
import { IRacingSdkReader, type IRacingSdkSnapshot } from "./sdk-reader";
import { parseIRacingSessionInfo, parseIRacingDriverUserId } from "@raceiq/capture-formats/iracing/session-info";
import {
  IRacingSourceFrameEncoder,
  type IRacingSessionSnapshot,
  type IRacingSourceFrameV3,
  type IRacingValue,
} from "@raceiq/capture-formats/iracing/source-frame";
import { iracingRecorder, type IRacingRecorder } from "./recorder";
import { NativeCaptureRateLimiter } from "@raceiq/game-sdk/games/shared/native-capture-rate-limiter";
import { getRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import {
  DumpToBinProcessor,
  IRacingFramePipeline,
  ParsingProcessor,
} from "./frame-pipeline";
import { acquireHighResolutionTimer, releaseHighResolutionTimer } from "@raceiq/game-sdk/games/shared/win-timer-resolution";
export { iracingActorFromSessionInfo } from "./driver-attribution";

export interface IRacingFrameReader {
  start(): void;
  stop(): Promise<void>;
  readLatest(): IRacingSdkSnapshot | null;
}

export interface IRacingTelemetrySourceOptions {
  reader?: IRacingFrameReader;
  dispatchRawFrame?: (rawFrame: Buffer, frameTimeMs?: number) => Promise<void>;
  registerIdentity?: (session: IRacingSessionSnapshot) => Promise<void>;
  onSnapshot?: (snapshot: IRacingSdkSnapshot, frameTimeMs: number) => void;
  pollIntervalMs?: number;
  recordingEnabled?: boolean;
  recordingDir?: string;
  recorder?: IRacingRecorder;
  /** Host-owned ingest; required unless `dispatchRawFrame` is supplied. */
  ports?: GameHostPorts;
}
interface QueuedIRacingFrame {
  rawFrame: Buffer;
  frameTimeMs: number;
  identity?: IRacingSessionSnapshot;
  identityKey?: string;
  resolve: (processed: boolean) => void;
}

async function dispatchThroughParser(ingest: GameIngestPort, rawFrame: Buffer, frameTimeMs?: number): Promise<void> {
  const packet = ingest.parsePacket(rawFrame, frameTimeMs);
  if (packet?.IsRaceOn) {
    await ingest.processPacket(packet, rawFrame, frameTimeMs);
  }
}

function numeric(values: Record<string, IRacingValue>, name: string, fallback = 0): number {
  const value = values[name];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Owns the iRacing telemetry polling loop and publishes raw frames into the exact
 * parser -> pipeline path used by the UDP games.
 */
export class IRacingTelemetrySource {
  private readonly reader: IRacingFrameReader;
  private readonly onSnapshot:
    | ((snapshot: IRacingSdkSnapshot, frameTimeMs: number) => void)
    | undefined;
  private readonly dispatchRawFrame: (rawFrame: Buffer, frameTimeMs?: number) => Promise<void>;
  private readonly registerIdentity:
    | ((session: IRacingSessionSnapshot) => Promise<void>)
    | undefined;
  private readonly pollIntervalMs: number;
  private readonly recordingEnabled: boolean;
  private readonly recordingDir: string | undefined;
  private readonly recorder: IRacingRecorder;
  private readonly ingest: GameIngestPort | undefined;
  private readonly frameEncoder = new IRacingSourceFrameEncoder();
  private readonly framePipeline = new IRacingFramePipeline();
  private readonly captureRateLimiter = new NativeCaptureRateLimiter();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private lastErrorLogAt = 0;
  private holdsTimerResolution = false;
  private cachedSessionInfoUpdate: number | null = null;
  private cachedSessionInfo: string | null = null;
  private cachedSessionNum: number | null = null;
  private cachedSession: IRacingSessionSnapshot | null = null;
  private cachedIdentityKey: string | null = null;
  private nativeDriverUserId: string | null = null;
  private nativeDriverActive: boolean | null = null;
  // SDK retains only its newest row. Capture and encode on every timer tick;
  // serialize slower persistence and pipeline work behind this in-memory queue.
  private readonly frameQueue: QueuedIRacingFrame[] = [];
  private pendingSnapshot: IRacingSdkSnapshot | null = null;
  private pendingSnapshotFrameTimeMs = 0;
  private drainPromise: Promise<void> | null = null;
  constructor(options: IRacingTelemetrySourceOptions = {}) {
    this.reader = options.reader ?? new IRacingSdkReader();
    this.registerIdentity = options.registerIdentity;
    this.ingest = options.ports?.ingest;
    this.onSnapshot = options.onSnapshot;
    this.dispatchRawFrame = options.dispatchRawFrame ??
      ((rawFrame, frameTimeMs) => dispatchThroughParser(requireHostPort(options.ports, "ingest", "IRacingTelemetrySource"), rawFrame, frameTimeMs));
    // Poll above the SDK's 60Hz rate so timer phase and brief processing overlap cannot miss ticks.
    // IRacingSdkReader deduplicates unchanged tick counts.
    this.pollIntervalMs = options.pollIntervalMs ?? 1000 / 240;
    this.recordingEnabled = options.recordingEnabled ?? false;
    this.recordingDir = options.recordingDir;
    this.recorder = options.recorder ?? iracingRecorder;
    if (this.recordingEnabled) {
      this.framePipeline.register(new DumpToBinProcessor(this.recorder));
    }
    this.framePipeline.register(new ParsingProcessor(this.dispatchRawFrame));
  }

  start(): void {
    if (this.running) return;
    this.captureRateLimiter.reset();
    this.pendingSnapshot = null;
    if (this.recordingEnabled && !this.recorder.recording) {
      const recordPath = this.recorder.start(this.recordingDir);
      console.log(`[iRacing] Recording mode: bin file created at ${recordPath}`);
    }
    this.reader.start();
    acquireHighResolutionTimer();
    this.holdsTimerResolution = true;
    this.running = true;
    this.timer = setInterval(() => void this.pollOnce(), this.pollIntervalMs);
    console.log("[iRacing] Telemetry source started");
  }

  async stop(): Promise<void> {
    this.running = false;
    this.ingest?.invalidateParserDriverEvidence("iracing", Date.now());
    this.nativeDriverActive = null;
    this.nativeDriverUserId = null;
    this.captureRateLimiter.reset();
    this.pendingSnapshot = null;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.holdsTimerResolution) {
      this.holdsTimerResolution = false;
      releaseHighResolutionTimer();
    }
    try {
      await this.reader.stop();
      await this.drainPromise;
    } finally {
      if (this.recordingEnabled) {
        await this.recorder.stop();
      }
      this.cachedSessionInfoUpdate = null;
      this.cachedSessionInfo = null;
      this.cachedSessionNum = null;
      this.cachedSession = null;
      this.cachedIdentityKey = null;
      this.frameQueue.length = 0;
      this.drainPromise = null;
      this.frameEncoder.reset();
      console.log("[iRacing] Telemetry source stopped");
    }
  }

  private observeDriverActivity(active: boolean, frameTimeMs: number): void {
    this.ingest?.invalidateNativeBindingCandidates("iracing", frameTimeMs);
    if (!active) this.ingest?.invalidateParserDriverEvidence("iracing", frameTimeMs);
    this.nativeDriverActive = active;
  }

  private sessionContextChanged(snapshot: IRacingSdkSnapshot, sessionNum: number): boolean {
    return !this.cachedSession || this.cachedSessionInfoUpdate !== snapshot.sessionInfoUpdate ||
      this.cachedSessionInfo !== snapshot.sessionInfo || this.cachedSessionNum !== sessionNum;
  }

  private refreshSession(snapshot: IRacingSdkSnapshot, sessionNum: number, frameTimeMs: number): IRacingSessionSnapshot {
    const session = parseIRacingSessionInfo(
      snapshot.sessionInfo,
      sessionNum,
    );
    const driverUserId = parseIRacingDriverUserId(snapshot.sessionInfo);
    if (driverUserId !== this.nativeDriverUserId || !this.cachedSession ||
      session.sessionId !== this.cachedSession.sessionId || session.subSessionId !== this.cachedSession.subSessionId ||
      session.sessionNum !== this.cachedSession.sessionNum || session.carId !== this.cachedSession.carId ||
      session.trackId !== this.cachedSession.trackId) this.ingest?.invalidateNativeBindingCandidates("iracing", frameTimeMs);
    this.nativeDriverUserId = driverUserId;
    this.cachedSessionInfoUpdate = snapshot.sessionInfoUpdate;
    this.cachedSessionInfo = snapshot.sessionInfo;
    this.cachedSessionNum = sessionNum;
    this.cachedSession = session;
    return session;
  }

  private adoptIdentity(session: IRacingSessionSnapshot): boolean {
    const identityKey = [
      session.carId,
      session.carName,
      session.trackId,
      session.trackName,
    ].join("\0");
    if (identityKey === this.cachedIdentityKey) return false;
    this.cachedIdentityKey = identityKey;
    return true;
  }

  async pollOnce(): Promise<boolean> {
    try {
      const latest = this.reader.readLatest();
      if (latest) {
        this.pendingSnapshot = latest;
        this.pendingSnapshotFrameTimeMs = Date.now();
      }
      const snapshot = this.pendingSnapshot;
      if (!snapshot) return false;
      const frameTimeMs = this.pendingSnapshotFrameTimeMs;
      const sessionNum = Math.trunc(numeric(snapshot.values, "SessionNum", 0));
      const active = snapshot.values.IsOnTrack === true || snapshot.values.IsOnTrack === 1;
      const activeChanged = this.nativeDriverActive !== active;
      const contextChanged = this.sessionContextChanged(snapshot, sessionNum);
      if (activeChanged) this.observeDriverActivity(active, frameTimeMs);
      if (this.running && !this.captureRateLimiter.shouldCapture(performance.now(), getRecordingFrequencyHz()) &&
        !activeChanged && !contextChanged) return false;
      this.pendingSnapshot = null;
      try {
        this.onSnapshot?.(snapshot, frameTimeMs);
      } catch (error) {
        this.logSourceError(error);
      }
      let session = this.cachedSession;
      let identity: IRacingSessionSnapshot | undefined;
      if (!session || this.sessionContextChanged(snapshot, sessionNum)) {
        session = this.refreshSession(snapshot, sessionNum, frameTimeMs);
        if (this.adoptIdentity(session)) identity = session;
      }
      const frame: IRacingSourceFrameV3 = {
        schemaVersion: 3,
        session,
        values: snapshot.values,
        sessionInfo: snapshot.sessionInfo,
        sessionInfoUpdate: snapshot.sessionInfoUpdate,
      };
      const rawFrame = this.frameEncoder.encode(frame);
      return await new Promise<boolean>((resolve) => {
        this.frameQueue.push({
          rawFrame,
          frameTimeMs,
          identity,
          identityKey: identity ? this.cachedIdentityKey ?? undefined : undefined,
          resolve,
        });
        this.startDrain();
      });
    } catch (error) {
      this.logSourceError(error);
      return false;
    }
  }

  private startDrain(): void {
    if (this.drainPromise) return;
    const drain = this.drainFrames();
    this.drainPromise = drain;
    void drain
      .finally(() => {
        if (this.drainPromise !== drain) return;
        this.drainPromise = null;
        if (this.frameQueue.length > 0) this.startDrain();
      })
      .catch(() => {});
  }

  private async drainFrames(): Promise<void> {
    let entry: QueuedIRacingFrame | undefined;
    while ((entry = this.frameQueue.shift())) {
      try {
        if (entry.identity) {
          await this.registerIdentity?.(entry.identity);
        }
      } catch (error) {
        if (
          entry.identityKey &&
          entry.identityKey === this.cachedIdentityKey
        ) {
          this.cachedIdentityKey = null;
          this.cachedSessionInfoUpdate = null;
        }
        this.logSourceError(error);
      }

      try {
        await this.framePipeline.process(entry);
        entry.resolve(true);
      } catch (error) {
        this.logSourceError(error);
        entry.resolve(false);
      }
    }
  }

  private logSourceError(error: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorLogAt < 5000) return;
    this.lastErrorLogAt = now;
    console.error(
      "[iRacing] Telemetry source frame failed:",
      error instanceof Error ? error.message : error,
    );
  }
}

/**
 * AC Evo Shared Memory Reader.
 *
 * Reuses Kunos BufferedKunosMemoryReader + TripletAssembler + TripletPipeline
 * infrastructure (same shared memory format). Key differences:
 *   - Uses acEvoProcessChecker (watches AssettoCorsaEVO.exe)
 *   - Uses native car/track identities from shared-memory names
 *   - Live capture accepts AC_LIVE/AC_PAUSE; dumps retain raw buffers with optional live display
 */

import { requireHostPort, type GameHostPorts, type GameIngestPort } from "@raceiq/game-sdk/games/host-ports";
import { BufferedKunosMemoryReader } from "@raceiq/game-kunos/buffered-memory-reader";
import type { IRealtimeKunosMemoryReader } from "@raceiq/game-kunos/memory-reader";
import { ACEVO_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { TripletAssembler, type TripletBacklogOptions } from "@raceiq/game-kunos/triplet-assembler";
import { withKunosRawDumpTap } from "@raceiq/game-kunos/raw-dump-reader";
import {
  createKunosTripletPipeline,
  TripletPipeline,
  type TripletProcessor,
} from "@raceiq/game-kunos/triplet-pipeline";
import { acquireHighResolutionTimer, releaseHighResolutionTimer } from "@raceiq/game-sdk/games/shared/win-timer-resolution";
import { acEvoRecorder } from "./recorder";
import { KunosRecorder } from "@raceiq/game-kunos/recorder";
import { ACEVO_STATUS, GRAPHICS_EVO, PHYSICS, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { isAcEvoFreeRoam } from "./layout-policy";
import { readAcEvoSessionPhase, TIME_ATTACK_FINISH_PHASE, TIME_ATTACK_RUN_PHASE } from "./time-attack";

function isLiveStatus(status: number): boolean {
  return status === ACEVO_STATUS.AC_LIVE || status === ACEVO_STATUS.AC_PAUSE;
}

/** Free Roam outside a Time Attack run is shown without a session or recording. */
function isLiveOnlyFrame(graphics: Buffer, staticData: Buffer): boolean {
  if (!isAcEvoFreeRoam(staticData)) return false;
  const phase = readAcEvoSessionPhase(graphics);
  return phase !== TIME_ATTACK_RUN_PHASE && phase !== TIME_ATTACK_FINISH_PHASE;
}

/** Gates live capture while AC Evo is outside a live or paused session. */
export class AcEvoStatusCheckProcessor implements TripletProcessor {
  private readonly ingest: GameIngestPort | undefined;
  private loggedInvalidStatus = false;

  constructor(ingest?: GameIngestPort) {
    this.ingest = ingest;
  }

  async process(triplet: { graphics: Buffer; frameTimeMs?: number }): Promise<boolean> {
    const status = triplet.graphics.readInt32LE(GRAPHICS_EVO.status.offset);
    if (!isLiveStatus(status)) {
      if (!this.loggedInvalidStatus) {
        this.ingest?.invalidateParserDriverEvidence("ac-evo", triplet.frameTimeMs);
        console.log(
          `[AC Evo StatusCheck] Pausing pipeline, status=${status} ` +
            `(AC_OFF=${ACEVO_STATUS.AC_OFF}, AC_REPLAY=${ACEVO_STATUS.AC_REPLAY})`,
        );
        this.loggedInvalidStatus = true;
      }
      return false;
    }
    if (this.loggedInvalidStatus) {
      console.log(`[AC Evo StatusCheck] Status=${status} — pipeline resuming`);
    }
    this.loggedInvalidStatus = false;
    return true;
  }
}

/**
 * Parses live frames. Free Roam is published to the dashboard without a session or recording,
 * except Time Attack runs, which are recorded as open-route laps (docs/plans/ac-evo-time-attack-contract.md).
 */
class AcEvoParsingProcessor implements TripletProcessor {
  private readonly ports: GameHostPorts | undefined;
  private inFreeRoam = false;
  private liveOnly = false;

  constructor(ports: GameHostPorts | undefined) {
    this.ports = ports;
  }

  async process(triplet: { physics: Buffer; graphics: Buffer; staticData: Buffer; frameTimeMs?: number }): Promise<undefined> {
    try {
      const sourceFrame = packTriplet(ACEVO_PACKED_MAGIC, 0, 0, triplet.physics, triplet.graphics, triplet.staticData);
      const ingest = requireHostPort(this.ports, "ingest", "AcEvoParsingProcessor");
      const freeRoam = isAcEvoFreeRoam(triplet.staticData);
      if (freeRoam !== this.inFreeRoam) {
        this.inFreeRoam = freeRoam;
        if (freeRoam) await ingest.finalizeActiveSession("ac-evo");
      }
      if (isLiveOnlyFrame(triplet.graphics, triplet.staticData)) {
        this.liveOnly = true;
        await ingest.publishLiveFrame(sourceFrame, triplet.frameTimeMs);
        return undefined;
      }
      if (this.liveOnly) {
        // Live-only frames advanced parser state outside replay history.
        this.liveOnly = false;
        ingest.resetParserState("ac-evo");
      }
      const packet = ingest.parsePacket(sourceFrame, triplet.frameTimeMs ?? 0);
      if (packet) await ingest.processPacket(packet, sourceFrame, triplet.frameTimeMs);
    } catch (err) {
      console.error("[AC Evo ParsingProcessor] Error:", err instanceof Error ? err.message : err);
      throw err;
    }
    return undefined;
  }
}

export interface AcEvoSharedMemoryReaderOptions {
  recordingEnabled?: boolean;
  memoryReader?: IRealtimeKunosMemoryReader;
  recorder?: KunosRecorder;
  recordingDir?: string;
  parser?: TripletProcessor;
  enableMetrics?: boolean;
  /** Host-owned ingest and diagnostics; required unless `parser` is supplied. */
  ports?: GameHostPorts;
  maxPendingFrames?: number;
  onOverflow?(error: Error): void;
  /** Receives the newest frame while older ones wait for processing. */
  onStalledFrame?(frame: Buffer, frameTimeMs: number, liveOnly: boolean): void;
}

function backlogOptions({ maxPendingFrames, onOverflow, onStalledFrame }: AcEvoSharedMemoryReaderOptions): TripletBacklogOptions {
  return {
    maxPendingFrames,
    onOverflow,
    onStalledFrame: onStalledFrame && (({ physics, graphics, staticData, frameTimeMs }) => {
      if (frameTimeMs === undefined || !isLiveStatus(graphics.readInt32LE(GRAPHICS_EVO.status.offset))) return;
      onStalledFrame(packTriplet(ACEVO_PACKED_MAGIC, 0, 0, physics, graphics, staticData), frameTimeMs, isLiveOnlyFrame(graphics, staticData));
    }),
  };
}

export class AcEvoSharedMemoryReader {
  private _bufferedReader: IRealtimeKunosMemoryReader;
  private _tripletAssembler: TripletAssembler;
  private _pipeline: TripletPipeline;
  private _running = false;
  private _connected = false;
  private _recordingEnabled: boolean;
  private readonly _recorder: KunosRecorder;
  private readonly _recordingDir: string | undefined;
  private readonly _parser: TripletProcessor;
  private readonly _ports: GameHostPorts | undefined;
  /** True while we hold a timer-resolution reference, so stop() releases exactly one. */
  private _holdsTimerResolution = false;

  constructor(options: boolean | AcEvoSharedMemoryReaderOptions = false) {
    const config = typeof options === "boolean"
      ? { recordingEnabled: options }
      : options;
    this._recordingEnabled = config.recordingEnabled ?? false;
    this._bufferedReader = config.memoryReader ?? withKunosRawDumpTap(this._recordingEnabled, new BufferedKunosMemoryReader({
      // AC Evo v0.6 uses acevo_pmf_* names (confirmed via handle.exe against
      // AssettoCorsaEVO.exe — ACC's acpmf_* names are not owned by the game).
      physicsName: "Local\\acevo_pmf_physics",
      graphicsName: "Local\\acevo_pmf_graphics",
      staticName: "Local\\acevo_pmf_static",
      physicsSize: PHYSICS.SIZE,
      graphicsSize: GRAPHICS_EVO.MAPPED_SIZE,
      staticSize: STATIC_EVO.SIZE,
      sessionIdOffset: null,
      logPrefix: "AC Evo",
    }), { physics: "Local\\acevo_pmf_physics", graphics: "Local\\acevo_pmf_graphics", staticData: "Local\\acevo_pmf_static" });
    const enableMetrics = config.enableMetrics ??
      (process.env.NODE_ENV !== "production" || process.env.ACC_METRICS === "1");
    this._tripletAssembler = new TripletAssembler(this._bufferedReader, enableMetrics, "AC Evo", config.ports?.logger, backlogOptions(config));
    this._pipeline = new TripletPipeline();
    this._recorder = config.recorder ?? acEvoRecorder;
    this._recordingDir = config.recordingDir;
    this._parser = config.parser ?? new AcEvoParsingProcessor(config.ports);
    this._ports = config.ports;

    if (this._recordingEnabled) {
      const recordPath = this._recorder.start(this._recordingDir, "ac-evo");
      console.log(`[AC Evo] Recording mode: bin file created at ${recordPath}`);
    }
  }

  get connected(): boolean {
    return this._connected;
  }

  get running(): boolean {
    return this._running;
  }

  /** Read current raw buffers for debugging. Returns null if not connected. */
  getDebugBuffers(): { physics: Buffer; graphics: Buffer; staticData: Buffer } | null {
    return this._bufferedReader.getDebugBuffers();
  }

  start(): void {
    if (this._running) return;
    this._running = true;
    console.log("[AC Evo] Starting shared memory reader...");

    // Process detection is handled by the central supervisor in packages/backend-core/runtime/native-sources.ts.
    this._onDetected();
  }

  async stop(): Promise<void> {
    this._running = false;
    await this._tripletAssembler.stop();
    await this._bufferedReader.stop();
    // Free-roam sessions are exempt from stale flush, so the source ending (game exit, shutdown) is what closes them.
    await this._ports?.ingest.finalizeActiveSession("ac-evo");
    this._connected = false;
    // Drop the timer resolution once no capture interval needs it. Guarded so a
    // stop() without a matching start() cannot underflow the refcount.
    if (this._holdsTimerResolution) {
      this._holdsTimerResolution = false;
      releaseHighResolutionTimer();
    }
    // Recording mode: this reader opened the bin file in its constructor, so
    // close it when the reader goes down (game exit / shutdown). Finalizes the
    // frameCount header instead of relying on the killed-process scan path.
    if (this._recordingEnabled) {
      await this._recorder.stop();
    }
    console.log("[AC Evo] Shared memory reader stopped");
  }

  private _onDetected(): void {
    if (this._connected) return;

    console.log("[AC Evo] AC Evo process detected, starting buffered reader...");
    this._ports?.ingest.resetParserState("ac-evo");

    // Raise the process timer resolution BEFORE any capture interval is armed.
    // On Windows the default 15.625ms tick rounds up every setInterval below it,
    // which silently collapses the reader's 300Hz/60Hz timers and the
    // assembler's 100Hz timer to ~63.5Hz. Held only for the capture's lifetime
    // because a raised resolution costs power.
    // See docs/research/telemetry-fidelity.md section 1.
    if (!this._holdsTimerResolution) {
      acquireHighResolutionTimer();
      this._holdsTimerResolution = true;
    }

    this._bufferedReader.start();
    this._connected = true;

    this._pipeline = createKunosTripletPipeline({
      recordingEnabled: this._recordingEnabled,
      recorder: this._recorder,
      parser: this._parser,
      gate: new AcEvoStatusCheckProcessor(),
    });
    console.log(
      this._recordingEnabled
        ? "[AC Evo] Triplet pipeline: AcEvoStatusCheckProcessor → DumpToBinProcessor → AcEvoParsingProcessor"
        : "[AC Evo] Triplet pipeline: AcEvoStatusCheckProcessor → AcEvoParsingProcessor",
    );

    this._tripletAssembler.start(this._pipeline.process.bind(this._pipeline));

    console.log("[AC Evo] Connected - buffers reading and pipeline active");
  }
}

/**
 * UDP listener: owns the telemetry port and reports what arrives on it.
 *
 * Packet flow:
 *   Game (60Hz UDP) -> UdpReceiver, in the live worker or on this thread
 *                   -> parsePacket (auto-detects game format)
 *                   -> live pipeline (session/lap/DB, WebSocket)
 *
 * The parser auto-detects whether incoming packets are Forza Dash (324 bytes)
 * or F1 2025 format based on packet structure and header signatures.
 */
import { resolve } from "node:path";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { processPacket, flushSessionRecorderBuffer, lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { WorkerSessionRecorder } from "@raceiq/capture-formats/session/worker-recorder";
import type { GameId } from "@raceiq/shared/games/ids";
import { timestampForFilename } from "@raceiq/game-sdk/session-capture/filename";
import { encodeFrameLength } from "@raceiq/capture-formats/session/framing";
import { RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";
import { UdpReceiver, type UdpCounters, type UdpSource } from "./udp-receiver";

const PACKETS_PER_SEC_WINDOW = 1000;

export class UdpListener {
  private readonly receiver: UdpReceiver;
  private source: UdpSource;

  constructor(ingest: typeof processPacket = processPacket) {
    this.receiver = new UdpReceiver({
      ingest,
      // Append raw datagrams to the dump BEFORE filtering or parsing so recordings
      // preserve the exact wire format (including small or unsupported packets).
      onDatagram: (datagram, frameTimeMs) => {
        if (datagram.length > 0) this._recorder?.writeRawCaptureRecord(Buffer.concat([encodeFrameLength(datagram.length, frameTimeMs), datagram]));
      },
    });
    this.source = this.receiver;
    this.previous = this.source.counters;
    this.baseline = this.previous;
  }

  /** Counters at the last status update, and at the last (re)start. */
  private previous: UdpCounters;
  private baseline: UdpCounters;
  private _receiving = false;
  private _packetsPerSec = 0;
  private _port = 5301;
  private _hostname = "0.0.0.0";
  private _recordingGameId: GameId | null = null;
  private _recorder: WorkerSessionRecorder | null = null;
  private _dumpOnly = false;
  private _lastDetectedGame: ReturnType<typeof getRunningGame> = null;
  private _lastRaceOn = false;
  private _lastWsPacketCount = 0;
  private _lastStatusAt = performance.now();
  private _statusTimer: ReturnType<typeof setInterval> | null = null;

  get droppedPackets(): number {
    return Math.max(0, this.source.counters.droppedPackets - this.baseline.droppedPackets);
  }

  get packetsPerSec(): number {
    return this._packetsPerSec;
  }

  get receiving(): boolean {
    return this._receiving || this.source.counters.acceptedPackets > this.previous.acceptedPackets;
  }

  /** Game sending packets over UDP, if any did. */
  get gameId(): GameId | null {
    return this.source.counters.gameId;
  }

  get port(): number {
    return this._port;
  }

  /** Receives through the live worker instead of this thread. Call before `start()`. */
  useSource(source: UdpSource): void {
    this.source = source;
    this.previous = source.counters;
    this.baseline = this.previous;
  }

  /**
   * Pin a recording gameId. When set, `start()` opens a timestamped .bin file
   * under packages/test-fixtures/artifacts/sessions/ and every incoming datagram is appended to it
   * with live-only WebSocket publication in dump mode, or normal processing otherwise.
   * AccSharedMemoryReader/AcEvoSharedMemoryReader constructors create their
   * .bin files when `recordingEnabled=true`. Used by `dev:dump:fm` / `dev:dump:f1`.
   */
  setRecordingGameId(gameId: GameId | null): void {
    this._recordingGameId = gameId;
  }
  setDumpOnly(enabled: boolean): void {
    this._dumpOnly = enabled;
    this.receiver.dumpOnly = enabled;
  }

  async start(port: number = 5301, hostname: string = "0.0.0.0"): Promise<void> {
    this._port = port;
    this._hostname = hostname;
    console.log(`[UDP] Starting listener on ${hostname}:${port}...`);

    if (this._recordingGameId && !this._recorder) {
      const dir = resolve(process.cwd(), "packages", "test-fixtures", "artifacts", "sessions");
      const timestamp = timestampForFilename();
      const filePath = resolve(dir, `${this._recordingGameId}-${timestamp}${RAW_DUMP_EXTENSION}`);
      this._recorder = new WorkerSessionRecorder(this._recordingGameId, { exclusiveFile: true, patchCountOnClose: true });
      this._recorder.start(filePath);
      this._recorder.writeMetaFrame();
    }

    // Native telemetry and game status must keep updating even if UDP cannot bind.
    // Own the timer so restart replaces, rather than stacks, status/flush loops.
    clearInterval(this._statusTimer ?? undefined);
    this.previous = this.source.counters;
    this._lastStatusAt = performance.now();
    this._lastWsPacketCount = wsManager.packetCount;
    this._statusTimer = setInterval(() => this.updateStatus(), PACKETS_PER_SEC_WINDOW);

    this._port = await this.source.start(port, hostname);
  }

  private updateStatus(): void {
    const statusAt = performance.now();
    const elapsedMs = Math.max(1, statusAt - this._lastStatusAt);
    this._lastStatusAt = statusAt;
    const counters = this.source.counters;
    this.updateUdpRate(counters);

    // Flush the session recorder's in-memory write buffer so rawByteOffset
    // stored on lap rows always has corresponding bytes on disk. Without
    // this, an abrupt termination leaves lap offsets pointing past EOF and
    // telemetry disappears from the analyse view.
    if (!this._dumpOnly) flushSessionRecorderBuffer();

    const telemetryPps = this.measureTelemetryPps(elapsedMs);
    const runningGame = counters.gameId === "gt7" && this._receiving ? (getServerGame("gt7") ?? null) : getRunningGame();
    // Read before a game change, which can finalize the session.
    const session = this._dumpOnly ? null : lapDetector.session;
    const raceOn = runningGame?.id === "fm-2023"
      ? counters.forzaRaceActive
      : this._receiving || telemetryPps > 0;

    this.trackGame(runningGame);
    this.trackRaceState(raceOn);
    this.broadcastStatus(telemetryPps, raceOn, runningGame, session);

    if (this._packetsPerSec > 0) {
      console.log(`[UDP] total=${counters.totalPackets - this.baseline.totalPackets} dropped=${this.droppedPackets} pps=${this._packetsPerSec}`);
    }
  }

  private updateUdpRate(counters: UdpCounters): void {
    const newPackets = Math.max(0, counters.totalPackets - this.previous.totalPackets);
    this._packetsPerSec = Math.round((newPackets * 1000) / Math.max(1, counters.readAtMs - this.previous.readAtMs));
    // GT7 replay/menu packets keep the socket busy without a driving seat.
    // Paused driving-seat packets are accepted, so a pause keeps the session open.
    this._receiving = counters.gameId === "gt7"
      ? counters.acceptedPackets > this.previous.acceptedPackets
      : this._packetsPerSec > 0 && this.receiving;
    this.previous = counters;
  }

  /**
   * Stream-wide activity: count packets handed to wsManager from any
   * source (UDP, ACC SHM, AC Evo SHM). FM explicitly reports race-off but
   * sends nothing during pit service, so its last reported state persists.
   */
  private measureTelemetryPps(elapsedMs: number): number {
    const wsCount = wsManager.packetCount;
    const telemetryPps = Math.round(((wsCount - this._lastWsPacketCount) * 1000) / elapsedMs);
    this._lastWsPacketCount = wsCount;
    return telemetryPps;
  }

  /** Logs game detection changes and finalizes the session if the game disconnects. */
  private trackGame(runningGame: ReturnType<typeof getRunningGame>): void {
    if (this._lastDetectedGame?.id !== runningGame?.id) {
      console.log(runningGame ? `[Game] ${runningGame.displayName} detected (state: ${runningGame.id})` : "[Game] state change to null");
      this.source.gameChanged(runningGame?.id ?? null);
    }
    this._lastDetectedGame = runningGame;
  }

  private trackRaceState(raceOn: boolean): void {
    if (this._lastRaceOn !== raceOn) console.log(raceOn ? "[State] Race on" : "[State] Race off");
    this._lastRaceOn = raceOn;
  }

  /** Sends the full server status to clients (replaces REST polling). */
  private broadcastStatus(
    telemetryPps: number,
    raceOn: boolean,
    runningGame: ReturnType<typeof getRunningGame>,
    session: typeof lapDetector.session,
  ): void {
    wsManager.broadcastStatus({
      udpPps: this._packetsPerSec,
      telemetryPps,
      isRaceOn: raceOn,
      droppedPackets: this.droppedPackets,
      udpPort: this._port,
      detectedGame: runningGame
        ? { id: runningGame.id, name: runningGame.shortName }
        : null,
      currentSession: session
        ? {
            id: session.sessionId,
            carId: session.carId,
            trackId: session.trackId,
          }
        : null,
    });
  }

  async stop(): Promise<void> {
    if (this._statusTimer) {
      clearInterval(this._statusTimer);
      this._statusTimer = null;
    }
    await this.source.stop();
    if (this._recorder) {
      // Await the flush on a clean shutdown. The format is append-only, so
      // even a hard kill only risks the last packet being truncated — but
      // waiting here means `Ctrl+C` produces a complete file.
      await this._recorder.stop();
      this._recorder = null;
    }
  }

  async restart(port: number, hostname?: string): Promise<void> {
    await this.stop();
    this.previous = this.source.counters;
    this.baseline = this.previous;
    this._receiving = false;
    this._packetsPerSec = 0;
    await this.start(port, hostname ?? this._hostname);
  }
}

export const udpListener = new UdpListener();

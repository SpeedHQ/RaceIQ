/**
 * UDP listener: receives telemetry datagrams from Forza or F1 2025 and dispatches them.
 *
 * Packet flow:
 *   Game (60Hz UDP) -> parsePacket (auto-detects game format)
 *                   -> lapDetector (session/lap/DB)
 *                   -> feedCalibrationPosition (track calibration, 10Hz)
 *                   -> wsManager.broadcast (WebSocket, 30Hz)
 *
 * The parser auto-detects whether incoming packets are Forza Dash (324 bytes)
 * or F1 2025 format based on packet structure and header signatures.
 */
import { Data, Effect } from "effect";
import { resolve } from "node:path";
import { parsePacket } from "@raceiq/backend-core/games/packet-dispatch";
import { isForzaRaceOffPacket } from "@raceiq/game-fm-2023/parser";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { processPacket, flushSessionRecorderBuffer, lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { createSocket } from "node:dgram";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { GT7Transport, readGT7TransportConfig } from "./gt7-transport";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { WorkerSessionRecorder } from "@raceiq/capture-formats/session/worker-recorder";
import type { GameId } from "@raceiq/shared/games/ids";
import { timestampForFilename } from "@raceiq/game-sdk/session-capture/filename";
import { encodeFrameLength } from "@raceiq/capture-formats/session/framing";
import { RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";


const MIN_PACKET_LENGTH = 29; // Minimum: F1 header size
const PACKETS_PER_SEC_WINDOW = 1000;
class PacketProcessingFailed extends Data.TaggedError("PacketProcessingFailed")<{ readonly cause: unknown }> {}

export class UdpListener {
  private readonly ingest: typeof processPacket;
  constructor(ingest: typeof processPacket = processPacket) { this.ingest = ingest; }

  private _droppedPackets = 0;
  private _totalPackets = 0;
  private _receiving = false;
  private _packetsInWindow = 0;
  private _packetsPerSec = 0;
  private _socket: { stop(): void } | null = null;
  private readonly gt7Transport = new GT7Transport();
  private _port = 5301;
  private _hostname = "0.0.0.0";
  private _recordingGameId: GameId | null = null;
  private _recorder: WorkerSessionRecorder | null = null;
  private _dumpOnly = false;
  private _lastDetectedGame: ReturnType<typeof getRunningGame> = null;
  private _lastUdpGameId: GameId | null = null;
  private _lastRaceOn = false;
  private _lastWsPacketCount = 0;
  private _forzaRaceActive = false;
  private _lastStatusAt = performance.now();
  private _statusTimer: ReturnType<typeof setInterval> | null = null;
  private _lastProcessingError: string | null = null;

  get droppedPackets(): number {
    return this._droppedPackets;
  }

  get packetsPerSec(): number {
    return this._packetsPerSec;
  }

  get receiving(): boolean {
    return this._receiving;
  }

  get port(): number {
    return this._port;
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
  }


  async start(port: number = 5301, hostname: string = "0.0.0.0"): Promise<void> {
    const gt7Config = featureFlags().gt7 ? readGT7TransportConfig(process.env) : null;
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
    this._lastStatusAt = performance.now();
    this._lastWsPacketCount = wsManager.packetCount;
    this._statusTimer = setInterval(() => {
      const statusAt = performance.now();
      const elapsedMs = Math.max(1, statusAt - this._lastStatusAt);
      this._lastStatusAt = statusAt;
      this._packetsPerSec = Math.round((this._packetsInWindow * 1000) / elapsedMs);
      this._packetsInWindow = 0;

      // Flush the session recorder's in-memory write buffer so rawByteOffset
      // stored on lap rows always has corresponding bytes on disk. Without
      // this, an abrupt termination leaves lap offsets pointing past EOF and
      // telemetry disappears from the analyse view.
      if (!this._dumpOnly) flushSessionRecorderBuffer();

      // Mark as not receiving if no packets in last second
      if (this._packetsPerSec === 0 && this._receiving) {
        this._receiving = false;
      }

      // Stream-wide activity: count packets handed to wsManager from any
      // source (UDP, ACC SHM, AC Evo SHM). FM explicitly reports race-off but
      // sends nothing during pit service, so its last reported state persists.
      const wsCount = wsManager.packetCount;
      const telemetryPps = Math.round(((wsCount - this._lastWsPacketCount) * 1000) / elapsedMs);
      this._lastWsPacketCount = wsCount;
      const runningGame = this.detectedGame();
      const session = this._dumpOnly ? null : lapDetector.session;
      const raceOn = runningGame?.id === "fm-2023"
        ? this._forzaRaceActive
        : this._receiving || telemetryPps > 0;

      // Broadcast full server status to clients (replaces REST polling)

      // Log game detection changes and finalize session if game disconnects
      if (this._lastDetectedGame?.id !== runningGame?.id) {
        if (runningGame) {
          console.log(`[Game] ${runningGame.displayName} detected (state: ${runningGame.id})`);
        } else {
          console.log("[Game] state change to null");
          this._forzaRaceActive = false;
          // Finalize session immediately when game disconnects
          if (!this._dumpOnly) {
            void lapDetector.finalizeCurrentSession().catch((error) => {
              console.error("[Live Telemetry] Session finalization failed:", error);
            });
          }
        }
      }
      this._lastDetectedGame = runningGame;

      // Log race state changes
      if (!this._lastRaceOn && raceOn) {
        console.log("[State] Race on");
      } else if (this._lastRaceOn && !raceOn) {
        console.log("[State] Race off");
      }
      this._lastRaceOn = raceOn;

      wsManager.broadcastStatus({
        udpPps: this._packetsPerSec,
        telemetryPps,
        isRaceOn: raceOn,
        droppedPackets: this._droppedPackets,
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

      if (this._packetsPerSec > 0) {
        console.log(`[UDP] total=${this._totalPackets} dropped=${this._droppedPackets} pps=${this._packetsPerSec}`);
      }
    }, PACKETS_PER_SEC_WINDOW);

    // Use dgram for socket buffer tuning — Bun.udpSocket doesn't expose setsockopt
    const sock = createSocket("udp4");
    sock.on("message", (sourceFrame: Buffer) => { Effect.runFork(this.receivePacket(sourceFrame)); });
    await new Promise<void>((resolve, reject) => {
      sock.bind(port, hostname, () => {
        this._port = sock.address().port;
        try {
          // F1 sends ~10 packet types per frame in bursts. The default 8KB OS buffer
          // overflows during bursts causing consistent packet loss (~20% drops).
          // 64MB ensures the OS can queue packets while the event loop processes them.
          sock.setRecvBufferSize(64 * 1024 * 1024);
          console.log(`[UDP] Receive buffer set to 64MB`);
        } catch {}
        resolve();
      });
      sock.on("error", reject);
    });
    this._socket = { stop: () => sock.close() };

    try {
      if (gt7Config) await this.gt7Transport.start(gt7Config, sock, hostname, frame => { Effect.runFork(this.receivePacket(frame)); });
    } catch (error) {
      await this.stop();
      throw error;
    }

    console.log(`[UDP] Listening on ${hostname}:${port}`);
  }

  private detectedGame() {
    return this._lastUdpGameId === "gt7" && this._receiving ? getServerGame("gt7") : getRunningGame();
  }

  private async handlePacket(sourceFrame: Buffer): Promise<void> {
    const frameTimeMs = Date.now();
    this._totalPackets++;
    this._packetsInWindow++;

    if (sourceFrame.length < MIN_PACKET_LENGTH) {
      this._droppedPackets++;
      return;
    }

    // Append raw datagrams to the dump BEFORE parsing so recordings preserve
    // the exact wire format (including any packets parsePacket would skip).
    this._recorder?.writeRawCaptureRecord(Buffer.concat([encodeFrameLength(sourceFrame.length, frameTimeMs), sourceFrame]));

    const runningGame = getRunningGame();
    if (!this._dumpOnly && runningGame?.id === "fm-2023" && isForzaRaceOffPacket(sourceFrame)) {
      // FM emits the same zeroed packet during pit service and after the race.
      // Keep live ownership; a resumed race replaces this provisional snapshot.
      if (this._forzaRaceActive) await lapDetector.snapshotIncompleteLap();
      return;
    }

    // Returns null when another game is paused/in menus.
    const packet = parsePacket(sourceFrame, frameTimeMs);
    if (!packet) return;

    this._receiving = true;
    this._lastUdpGameId = packet.gameId;
    if (packet.gameId === "fm-2023") this._forzaRaceActive = true;
    await this.ingest(packet, sourceFrame, frameTimeMs);
    this._lastProcessingError = null;
  }

  // A rejected datagram handler is an unhandled rejection, which bootstrap.ts turns into process exit.
  private receivePacket(sourceFrame: Buffer) {
    return Effect.tryPromise({ try: () => this.handlePacket(sourceFrame), catch: cause => new PacketProcessingFailed({ cause }) }).pipe(
      Effect.catchTag("PacketProcessingFailed", ({ cause }) => Effect.sync(() => this.onPacketFailed(cause))),
    );
  }

  private onPacketFailed(error: unknown): void {
    this._droppedPackets++;
    const message = error instanceof Error ? error.message : String(error);
    if (message === this._lastProcessingError) return;
    this._lastProcessingError = message;
    console.error("[UDP] Packet processing failed; dropping packet:", error);
  }

  async stop(): Promise<void> {
    if (this._statusTimer) {
      clearInterval(this._statusTimer);
      this._statusTimer = null;
    }
    if (this._socket) {
      this._socket.stop();
      this._socket = null;
      console.log("[UDP] Listener stopped");
    }
    this.gt7Transport.stop();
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
    this._droppedPackets = 0;
    this._totalPackets = 0;
    this._receiving = false;
    this._packetsInWindow = 0;
    this._packetsPerSec = 0;
    this._forzaRaceActive = false;
    this._lastUdpGameId = null;
    await this.start(port, hostname ?? this._hostname);
  }
}

export const udpListener = new UdpListener();

import { createSocket, type Socket } from "node:dgram";
import { Data, Effect } from "effect";
import { parsePacket } from "@raceiq/backend-core/games/packet-dispatch";
import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { liveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { lapDetector, processPacket } from "@raceiq/backend-core/telemetry/live-pipeline";
import type { GameId } from "@raceiq/shared/games/ids";
import { isForzaRaceOffPacket } from "@raceiq/game-fm-2023/parser";
import { withScreenReading } from "@raceiq/game-fm-2023/screen-reading";

const MIN_PACKET_LENGTH = 29; // Minimum: F1 header size
class PacketProcessingFailed extends Data.TaggedError("PacketProcessingFailed")<{ readonly cause: unknown }> {}

/** Totals since the receiver was created. */
export interface UdpCounters {
  readAtMs: number;
  totalPackets: number;
  droppedPackets: number;
  /** Packets recognised as telemetry from a running game. */
  acceptedPackets: number;
  forzaRaceActive: boolean;
  /** Game the packets come from, which may run on a console or another PC. */
  gameId: GameId | null;
}

export const NO_UDP_COUNTERS: UdpCounters = { readAtMs: 0, totalPackets: 0, droppedPackets: 0, acceptedPackets: 0, forzaRaceActive: false, gameId: null };

/** Receives game datagrams, on this thread or in the live worker. */
export interface UdpSource {
  readonly counters: UdpCounters;
  /** Returns the bound port. */
  start(port: number, hostname: string): Promise<number>;
  stop(): Promise<void>;
  /** `null` reports that the tracked game's process has exited, which closes its recording source. */
  gameChanged(gameId: string | null): void;
}

interface UdpReceiverOptions {
  ingest?: typeof processPacket;
  /** Sees every datagram before filtering. */
  onDatagram?(datagram: Buffer, frameTimeMs: number): void;
  /** Decides when a datagram is processed. Immediately when omitted. */
  schedule?(datagram: Buffer, frameTimeMs: number, process: () => Promise<void>): void;
}

export class UdpReceiver implements UdpSource {
  /** Publishes live packets only: no session to snapshot or finalize. */
  dumpOnly = false;
  private readonly ingest: typeof processPacket;
  private readonly onDatagram: UdpReceiverOptions["onDatagram"];
  private readonly schedule: NonNullable<UdpReceiverOptions["schedule"]>;
  private socket: Socket | null = null;
  private totalPackets = 0;
  private droppedPackets = 0;
  private acceptedPackets = 0;
  private forzaRaceActive = false;
  private gameId: GameId | null = null;
  private lastProcessingError: string | null = null;

  constructor({ ingest = processPacket, onDatagram, schedule = (_datagram, _time, process) => { void process(); } }: UdpReceiverOptions = {}) {
    this.ingest = ingest;
    this.onDatagram = onDatagram;
    this.schedule = schedule;
  }

  get counters(): UdpCounters {
    return {
      readAtMs: performance.timeOrigin + performance.now(),
      totalPackets: this.totalPackets,
      droppedPackets: this.droppedPackets,
      acceptedPackets: this.acceptedPackets,
      forzaRaceActive: this.forzaRaceActive,
      gameId: this.gameId,
    };
  }

  async start(port: number, hostname: string): Promise<number> {
    const socket = createSocket("udp4");
    socket.on("message", (datagram) => this.receive(datagram));
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    socket.on("error", reject);
    socket.bind(port, hostname, resolve);
    try {
      await promise;
    } catch (error) {
      socket.close();
      throw error;
    }
    try {
      // F1 sends ~10 packet types per frame in bursts. The default 8KB OS buffer
      // overflows during bursts causing consistent packet loss (~20% drops).
      // 64MB ensures the OS can queue packets while the event loop processes them.
      socket.setRecvBufferSize(64 * 1024 * 1024);
      console.log("[UDP] Receive buffer set to 64MB");
    } catch {}
    this.socket = socket;
    const bound = socket.address().port;
    console.log(`[UDP] Listening on ${hostname}:${bound}`);
    return bound;
  }

  async stop(): Promise<void> {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
      console.log("[UDP] Listener stopped");
    }
    this.forzaRaceActive = false;
  }

  gameChanged(gameId: string | null): void {
    if (gameId) return;
    this.forzaRaceActive = false;
    if (this.dumpOnly) return;
    void lapDetector.finalizeCurrentSession(true).catch((error) => {
      console.error("[Live Telemetry] Session finalization failed:", error);
    });
  }

  private receive(datagram: Buffer): void {
    const frameTimeMs = Date.now();
    this.totalPackets++;
    this.onDatagram?.(datagram, frameTimeMs);
    if (datagram.length < MIN_PACKET_LENGTH) {
      this.droppedPackets++;
      return;
    }
    this.schedule(datagram, frameTimeMs, () => Effect.runPromise(this.processSafely(datagram, frameTimeMs)));
  }

  private async process(datagram: Buffer, frameTimeMs: number): Promise<void> {
    if (!this.dumpOnly && getRunningGame()?.id === "fm-2023" && isForzaRaceOffPacket(datagram)) {
      liveScreenStandings.raceOff("fm-2023");
      // FM emits the same zeroed packet during pit service and after the race.
      // Keep live ownership; a resumed race replaces this provisional snapshot.
      if (this.forzaRaceActive) await lapDetector.snapshotIncompleteLap();
      return;
    }
    const frame = !this.dumpOnly && getRunningGame()?.id === "fm-2023"
      ? withScreenReading(datagram, (progress) => liveScreenStandings.recordedReading(progress)) : datagram;
    // Returns null when another game is paused/in menus.
    const packet = parsePacket(frame, frameTimeMs);
    if (!packet) return;
    this.acceptedPackets++;
    this.gameId = packet.gameId;
    if (packet.gameId === "fm-2023") this.forzaRaceActive = true;
    await this.ingest(packet, frame, frameTimeMs);
    this.lastProcessingError = null;
  }

  // A rejected datagram handler is an unhandled rejection, which bootstrap.ts turns into process exit.
  private processSafely(datagram: Buffer, frameTimeMs: number) {
    return Effect.tryPromise({ try: () => this.process(datagram, frameTimeMs), catch: cause => new PacketProcessingFailed({ cause }) }).pipe(
      Effect.catchTag("PacketProcessingFailed", ({ cause }) => Effect.sync(() => this.onPacketFailed(cause))),
    );
  }

  private onPacketFailed(error: unknown): void {
    this.droppedPackets++;
    const message = error instanceof Error ? error.message : String(error);
    if (message === this.lastProcessingError) return;
    this.lastProcessingError = message;
    console.error("[UDP] Packet processing failed; dropping packet:", error);
  }
}

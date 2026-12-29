import { requireHostPort, type GameHostPorts } from "@raceiq/game-sdk/games/host-ports";
import { RaceRoomDumpRecorder } from "./recorder";
import { registerRaceRoomTrack } from "@raceiq/game-raceroom-metadata/index";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { encodeRaceRoomFrame } from "./frame";
import { RaceRoomSharedMemoryReader } from "./memory-reader";
import { isRaceRoomSessionEnd, normalizeRaceRoomFrame, R3E } from "./normalizer";

const STALE_AFTER_MS = 3000;

export interface SourceOptions {
  dispatchRawFrame?: (raw: Buffer, timestampMs: number) => Promise<void>;
  ports?: GameHostPorts;
  recordingEnabled?: boolean;
  recordingDir?: string;
  dump?: boolean;
  dumpDirectory?: string;
  reader?: Pick<RaceRoomSharedMemoryReader, "readLatest" | "disconnect" | "stop">;
  dispatch?: (packet: TelemetryPacket, raw: Buffer, timestampMs: number) => Promise<void>;
  finish?: () => Promise<void>;
  registerTrack?: (id: string, name: string) => Promise<void>;
}

export class RaceRoomTelemetrySource {
  private readonly reader: NonNullable<SourceOptions["reader"]>;
  private readonly dispatch: NonNullable<SourceOptions["dispatch"]>;
  private readonly optionsDispatch: boolean;
  private readonly dispatchRawFrame: SourceOptions["dispatchRawFrame"];
  private readonly ports: GameHostPorts | undefined;
  private readonly finish: NonNullable<SourceOptions["finish"]>;
  private readonly registerTrack: NonNullable<SourceOptions["registerTrack"]>;
  private readonly dumpDirectory: string;
  private readonly recorder: RaceRoomDumpRecorder | null;
  private readonly registeredTracks = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: Promise<void> | null = null;
  private previous: Buffer | null = null;
  private lastFrameAt = 0;
  private mappingCheckedAt = 0;
  private lastReadableAt = 0;
  private staleMappingHandled = false;
  private frozenTick: number | null = null;
  private epoch = Date.now() >>> 0;
  private active = false;
  private lastErrorAt = 0;
  private lastDumpFlushAt = 0;

  constructor(options: SourceOptions = {}) {
    this.optionsDispatch = !!options.dispatch;
    this.dispatchRawFrame = options.dispatchRawFrame;
    this.ports = options.ports;
    this.dumpDirectory = options.recordingDir ?? options.dumpDirectory ?? "packages/test-fixtures/artifacts/sessions";
    this.recorder = (options.recordingEnabled ?? options.dump) ? new RaceRoomDumpRecorder() : null;
    this.reader = options.reader ?? new RaceRoomSharedMemoryReader();

    this.dispatch = options.dispatch ?? (async (packet, raw, timestampMs) => {
      await requireHostPort(options.ports, "ingest", "RaceRoomTelemetrySource").processPacket(packet, raw, timestampMs);
    });
    this.finish = options.finish ?? (async () => {
      await requireHostPort(options.ports, "ingest", "RaceRoomTelemetrySource").finalizeActiveSession("raceroom");
    });
    this.registerTrack = options.registerTrack ?? (async (id, name) => {
      await requireHostPort(options.ports, "identities", "RaceRoomTelemetrySource").registerTrack("raceroom", id, name);
      registerRaceRoomTrack(id, name);
    });
  }

  start(): void {
    if (this.timer) return;
    if (this.recorder) {
      this.recorder.start(this.dumpDirectory);
    }
    this.timer = setInterval(() => {
      void this.pollOnce().catch(error => {
        const now = Date.now();
        if (now - this.lastErrorAt < 5000) return;
        this.lastErrorAt = now;
        console.warn("[RaceRoom] Telemetry poll failed", error);
      });
    }, 16);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      await this.pending;
    } finally {
      this.reader.stop();
      this.previous = null;
      this.staleMappingHandled = false;
      this.frozenTick = null;
      try { await this.endSession(); }
      finally {
        if (this.recorder?.recording) await this.recorder.stop();
      }
    }
  }

  pollOnce(): Promise<void> {
    return this.pending ??= this.poll().finally(() => { this.pending = null; });
  }

  private async endSession(): Promise<void> {
    if (!this.active) return;
    await this.finish();
    this.active = false;
    this.epoch = (this.epoch + 1) >>> 0;
  }

  private async handleUnchangedMemory(time: number): Promise<void> {
    if (!this.previous) return;
    if (this.previous.readInt32LE(R3E.game_paused) === 1) return this.handlePausedMemory(this.previous, time);
    if (this.staleMappingHandled || time - this.lastFrameAt < STALE_AFTER_MS) return;
    this.staleMappingHandled = true;
    // A reader can keep an obsolete mapping alive after a fast game restart.
    this.reader.disconnect();
    await this.endFrozenSession(this.previous);
  }

  /** A pause can last any time, so only a mapping that is gone shows that the player quit the game. */
  private async handlePausedMemory(paused: Buffer, time: number): Promise<void> {
    if (time - this.lastReadableAt >= STALE_AFTER_MS) return this.endFrozenSession(paused);
    if (time - this.mappingCheckedAt < STALE_AFTER_MS) return;
    this.mappingCheckedAt = time;
    // An open view keeps the mapping of a closed game alive, so let go and reconnect.
    this.reader.disconnect();
  }

  private async endFrozenSession(memory: Buffer): Promise<void> {
    await this.endSession();
    this.frozenTick = memory.readInt32LE(R3E.player_game_simulation_ticks);
  }

  private dumpFrame(raw: Buffer, time: number): void {
    if (!this.recorder) return;
    this.recorder.writeFrame(raw);
    if (time - this.lastDumpFlushAt < 1000) return;
    this.recorder.flush();
    this.lastDumpFlushAt = time;
  }

  private async registerPacketTrack(packet: TelemetryPacket): Promise<void> {
    const name = packet.raceroom?.trackName;
    if (this.recorder || !name || this.registeredTracks.has(packet.trackId)) return;
    await this.registerTrack(packet.trackId, name);
    this.registeredTracks.add(packet.trackId);
  }

  private async poll(): Promise<void> {
    const memory = this.reader.readLatest();
    const time = Date.now();
    if (memory) this.lastReadableAt = time;
    if (!memory || (this.previous && memory.equals(this.previous))) return this.handleUnchangedMemory(time);
    const lastTick = this.previous?.readInt32LE(R3E.player_game_simulation_ticks);
    const tick = memory.readInt32LE(R3E.player_game_simulation_ticks);
    // Fields outside the simulation can still change while it hangs; only a new tick may start another session.
    if (tick === this.frozenTick) return;
    this.frozenTick = null;
    if (isRaceRoomSessionEnd(memory) || (lastTick !== undefined && tick < lastTick)) await this.endSession();
    this.previous = Buffer.from(memory);
    this.lastFrameAt = time;
    this.mappingCheckedAt = time;
    this.staleMappingHandled = false;
    const raw = encodeRaceRoomFrame(memory, time, this.epoch);
    this.dumpFrame(raw, time);
    const packet = this.optionsDispatch || this.dispatchRawFrame ? normalizeRaceRoomFrame(raw) : requireHostPort(this.ports, "ingest", "RaceRoomTelemetrySource").parsePacket(raw, time);
    if (!packet) {
      await this.dispatchRawFrame?.(raw, time);
      return;
    }
    await this.registerPacketTrack(packet);
    this.active = true;
    if (this.dispatchRawFrame) await this.dispatchRawFrame(raw, time);
    else await this.dispatch(packet, raw, time);
  }
}

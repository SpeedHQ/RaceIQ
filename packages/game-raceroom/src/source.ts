import { requireHostPort, type GameHostPorts } from "@raceiq/game-sdk/games/host-ports";
import { RaceRoomDumpRecorder } from "./recorder";
import { registerRaceRoomTrack } from "@raceiq/game-raceroom-metadata/index";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { encodeRaceRoomFrame } from "./frame";
import { RaceRoomSharedMemoryReader } from "./memory-reader";
import { isRaceRoomSessionEnd, normalizeRaceRoomFrame, R3E } from "./normalizer";

interface SourceOptions {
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
  private epoch = Date.now() >>> 0;
  private active = false;
  private lastErrorAt = 0;
  private lastDumpFlushAt = 0;

  constructor(options: SourceOptions = {}) {
    this.optionsDispatch = !!options.dispatch;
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

  private async poll(): Promise<void> {
    const memory = this.reader.readLatest();
    const time = Date.now();
    if (!memory || (this.previous && memory.equals(this.previous))) {
      if (this.previous && time - this.lastFrameAt >= 3000) {
        // A reader can keep an obsolete mapping alive after a fast game restart.
        this.reader.disconnect();
        if (this.previous.readInt32LE(R3E.game_paused) !== 1) await this.endSession();
        this.previous = null;
      }
      return;
    }
    const lastTick = this.previous?.readInt32LE(R3E.player_game_simulation_ticks);
    const tick = memory.readInt32LE(R3E.player_game_simulation_ticks);
    if (isRaceRoomSessionEnd(memory) || (lastTick !== undefined && tick < lastTick)) await this.endSession();
    this.previous = memory;
    this.lastFrameAt = time;
    const raw = encodeRaceRoomFrame(memory, time, this.epoch);
    if (this.recorder) {
      this.recorder.writeFrame(raw);
      if (time - this.lastDumpFlushAt >= 1000) {
        this.recorder.flush();
        this.lastDumpFlushAt = time;
      }
    }
    const packet = this.optionsDispatch ? normalizeRaceRoomFrame(raw) : requireHostPort(this.ports, "ingest", "RaceRoomTelemetrySource").parsePacket(raw, time);
    if (!packet) return;
    const name = packet.raceroom?.trackName;
    if (!this.recorder && name && !this.registeredTracks.has(packet.trackId)) {
      await this.registerTrack(packet.trackId, name);
      this.registeredTracks.add(packet.trackId);
    }
    this.active = true;
    await this.dispatch(packet, raw, time);
  }
}

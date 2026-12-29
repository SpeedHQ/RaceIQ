import { Effect, Schedule } from "effect";
import { accBroadcastClient } from "@raceiq/game-acc/broadcast-client";
import { AccSharedMemoryReader } from "@raceiq/game-acc/shared-memory";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { AMS2TelemetrySource, type AMS2SourceOptions } from "@raceiq/game-ams2/source";
import { registerLiveIRacingIdentity } from "@raceiq/game-iracing/identity";
import { IRacingTelemetrySource, type IRacingTelemetrySourceOptions } from "@raceiq/game-iracing/source";
import type { IRealtimeKunosMemoryReader } from "@raceiq/game-kunos/memory-reader";
import { LMUTelemetrySource, type LMUTelemetrySourceOptions } from "@raceiq/game-lmu/source";
import { RaceRoomTelemetrySource, type SourceOptions as RaceRoomSourceOptions } from "@raceiq/game-raceroom/source";
import { registerRaceRoomTrack } from "@raceiq/game-raceroom-metadata/index";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { createPreviewParser } from "@raceiq/backend-core/games/packet-dispatch";
import { failOverflowedRecording, previewLivePacket } from "@raceiq/backend-core/telemetry/live-pipeline";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { FrameQueue } from "./frame-queue";
import type { NativeGame, SharedMemoryBuffers, WorkerToMain } from "./protocol";

/** Stands in for the running games. */
export interface SourceReaders {
  acc?: IRealtimeKunosMemoryReader;
  "ac-evo"?: IRealtimeKunosMemoryReader;
  iracing?: IRacingTelemetrySourceOptions["reader"];
  lmu?: LMUTelemetrySourceOptions["reader"];
  ams2?: AMS2SourceOptions["reader"];
  raceroom?: RaceRoomSourceOptions["reader"];
}

export interface GameSource {
  start(): void;
  stop(): Promise<void>;
  /** Repeated while the game runs. */
  keepAlive?(): void;
  getDebugBuffers?(): SharedMemoryBuffers | null;
}

interface SourceContext {
  readers: SourceReaders;
  queue: FrameQueue;
  maxPendingFrames?: number;
  send(message: WorkerToMain): void;
}

/** About a minute of Kunos frames, 35 MB, at the highest recording frequency. */
const MAX_PENDING_FRAMES = 6_000;
const LOGGING_STATE_INTERVAL_MS = 500;

function dispatchThrough(queue: FrameQueue, gameId: NativeGame, accepts: (packet: TelemetryPacket) => boolean) {
  const { ingest } = backendGameHostPorts;
  return async (frame: Buffer, frameTimeMs = Date.now()): Promise<void> => {
    queue.frame({
      gameId, frame, frameTimeMs, accepts,
      async process() {
        const packet = ingest.parsePacket(frame, frameTimeMs);
        if (packet && accepts(packet)) await ingest.processPacket(packet, frame, frameTimeMs);
      },
    });
  };
}

function isRaceOn(packet: TelemetryPacket): boolean {
  return Boolean(packet.IsRaceOn);
}

/**
 * Names a car or track ahead of the frames that use it. A failed name is saved later instead,
 * so frames do not wait for it.
 */
function createIdentityRegistrar(queue: FrameQueue) {
  let current: object | null = null;
  return {
    register(save: () => Promise<void>): void {
      const identity = current = {};
      const retry = Effect.retry(Effect.tryPromise(save), { schedule: Schedule.spaced("1 second"), while: () => current === identity });
      void queue.task(save).catch((error) => {
        console.error("[LiveWorker] Car and track names were not saved; trying again:", error);
        return Effect.runPromise(retry);
      }).catch(() => {});
    },
    stop(): void {
      current = null;
    },
  };
}

function withRegistrar(source: GameSource, registrar: ReturnType<typeof createIdentityRegistrar>): GameSource {
  return {
    start: () => source.start(),
    stop() {
      registrar.stop();
      return source.stop();
    },
  };
}

function kunosBacklog(gameId: "acc" | "ac-evo", { maxPendingFrames }: SourceContext) {
  const parsePreview = createPreviewParser(gameId);
  return {
    ports: backendGameHostPorts,
    maxPendingFrames: maxPendingFrames ?? MAX_PENDING_FRAMES,
    onOverflow: failOverflowedRecording,
    onStalledFrame(frame: Buffer, frameTimeMs: number, liveOnly = false) {
      const packet = parsePreview(frame, frameTimeMs);
      if (packet) previewLivePacket(packet, frameTimeMs, liveOnly);
    },
  };
}

function createAccSource(context: SourceContext): GameSource {
  const reader = new AccSharedMemoryReader({ ...kunosBacklog("acc", context), memoryReader: context.readers.acc });
  const connectBroadcast = () => {
    void accBroadcastClient.start().catch((error) => console.error("[ACC Broadcast] Start failed:", error));
  };
  return {
    start() {
      connectBroadcast();
      reader.start();
    },
    keepAlive: connectBroadcast,
    async stop() {
      await reader.stop();
      await accBroadcastClient.stop();
    },
    getDebugBuffers: () => reader.getDebugBuffers(),
  };
}

function createIRacingSource({ readers, queue, send }: SourceContext): GameSource {
  const { identities } = backendGameHostPorts;
  const registrar = createIdentityRegistrar(queue);
  let reported = "";
  let reportedAt = 0;
  return withRegistrar(new IRacingTelemetrySource({
    reader: readers.iracing,
    dispatchRawFrame: dispatchThrough(queue, "iracing", isRaceOn),
    async registerIdentity(session) {
      const { carId, carName, trackId, trackName } = session;
      registrar.register(async () => {
        await registerLiveIRacingIdentity(identities, session);
        send({ type: "iracing-identity", identity: { carId, carName, trackId, trackName } });
      });
    },
    onSnapshot({ values: { IsDiskLoggingEnabled, IsDiskLoggingActive } }, frameTimeMs) {
      const state = `${IsDiskLoggingEnabled}:${IsDiskLoggingActive}`;
      if (state === reported && frameTimeMs - reportedAt < LOGGING_STATE_INTERVAL_MS) return;
      reported = state;
      reportedAt = frameTimeMs;
      send({ type: "iracing-logging", values: { IsDiskLoggingEnabled, IsDiskLoggingActive }, frameTimeMs });
    },
  }), registrar);
}

function createLmuSource({ readers, queue }: SourceContext): GameSource {
  const { lmuContext } = backendGameHostPorts;
  return new LMUTelemetrySource({
    reader: readers.lmu,
    rest: readers.lmu ? false : undefined,
    dispatchRawFrame: dispatchThrough(queue, "lmu", isRaceOn),
    publishUnavailable: (context) => { void queue.task(() => lmuContext.invalidateLmuTelemetry(context)); },
    publishScoringContext: (context) => { void queue.task(() => lmuContext.publishLmuContext(context)); },
  });
}

function createAms2Source({ readers, queue }: SourceContext): GameSource {
  const { identities, ingest } = backendGameHostPorts;
  const registrar = createIdentityRegistrar(queue);
  return withRegistrar(new AMS2TelemetrySource({
    reader: readers.ams2,
    dispatchRawFrame: dispatchThrough(queue, "ams2", () => true),
    async registerIdentity({ ams2, carId, trackId }) {
      if (!ams2) return;
      registrar.register(async () => {
        await identities.registerCar("ams2", carId, ams2.carName);
        await identities.registerTrack("ams2", trackId, ams2.trackName);
      });
    },
    async onSessionEnd() {
      void queue.task(() => ingest.finalizeActiveSession("ams2"))
        .catch((error) => console.error("[LiveWorker] Session finalization failed:", error));
    },
  }), registrar);
}

function createRaceRoomSource({ readers, queue }: SourceContext): GameSource {
  const { identities, ingest } = backendGameHostPorts;
  const registrar = createIdentityRegistrar(queue);
  return withRegistrar(new RaceRoomTelemetrySource({
    reader: readers.raceroom,
    dispatchRawFrame: dispatchThrough(queue, "raceroom", () => true),
    async registerTrack(trackId, name) {
      registerRaceRoomTrack(trackId, name);
      registrar.register(async () => { await identities.registerTrack("raceroom", trackId, name); });
    },
    async finish() {
      void queue.task(() => ingest.finalizeActiveSession("raceroom"))
        .catch((error) => console.error("[LiveWorker] Session finalization failed:", error));
    },
  }), registrar);
}

export function createGameSource(game: NativeGame, context: SourceContext): GameSource {
  switch (game) {
    case "acc": return createAccSource(context);
    case "ac-evo": return new AcEvoSharedMemoryReader({ ...kunosBacklog("ac-evo", context), memoryReader: context.readers["ac-evo"] });
    case "iracing": return createIRacingSource(context);
    case "lmu": return createLmuSource(context);
    case "ams2": return createAms2Source(context);
    case "raceroom": return createRaceRoomSource(context);
  }
}

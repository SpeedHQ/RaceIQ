import { accBroadcastClient } from "@raceiq/game-acc/broadcast-client";
import { AccSharedMemoryReader } from "@raceiq/game-acc/shared-memory";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import type { LiveWorkerHost } from "../live-worker/host";
import { NATIVE_GAMES } from "../live-worker/protocol";
import { IRacingTelemetrySource } from "@raceiq/game-iracing/source";
import { IRacingSdkReader } from "@raceiq/game-iracing/sdk-reader";
import { IRacingRawDumpReader, IRACING_MEMORY_MAP_NAME } from "@raceiq/game-iracing/raw-dump-reader";
import { iracingRecorder } from "@raceiq/game-iracing/recorder";
import { RawSectionTap } from "@raceiq/game-sdk/session-capture/raw-section-tap";
import { registerLiveIRacingIdentity } from "@raceiq/game-iracing/identity";
import { iracingCaptureManager } from "./iracing-capture";
import { RaceRoomTelemetrySource } from "@raceiq/game-raceroom/source";
import { AMS2TelemetrySource } from "@raceiq/game-ams2/source";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";
import { createLMUDumpReader } from "@raceiq/game-lmu/dump-reader";
import { isGameRunning } from "@raceiq/backend-core/games/running-game";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import {
  getAccReader,
  getAcEvoReader,
  getIracingSource,
  getLmuSource,
  getRaceRoomSource,
  setRaceRoomSource,
  getAms2Source,
  setAms2Source,
  setAccReader,
  setAcEvoReader,
  setIracingSource,
  setLmuSource,
} from "./live-readers";
import { superviseSource } from "@raceiq/backend-core/runtime/source-supervisor";
import { IS_WINDOWS } from "@raceiq/runtime-config/platform/shell";

const SOURCE_POLL_MS = 2000;

export interface NativeSourceSupervisor {
  stop(): Promise<void>;
}

export function startNativeSourceSupervisor(
  recordingGameId: string | null,
  dumpMode = false,
  liveWorker: LiveWorkerHost | null = null,
): NativeSourceSupervisor {
  const pendingStops = new Set<Promise<void>>();
  const trackStop = (stop: Promise<void> | null): void => {
    if (!stop) return;
    pendingStops.add(stop);
    void stop.then(
      () => pendingStops.delete(stop),
      () => pendingStops.delete(stop),
    );
  };

  // E2E harnesses inject their own sources; they must still be stopped on shutdown.
  const pollingEnabled = IS_WINDOWS && process.env.RACEIQ_E2E !== "1";
  let wasAccRunning = false;
  if (pollingEnabled) console.log(`[Supervisor] Watching for native telemetry games (acc, ac-evo, iracing, lmu, ams2, raceroom) — 2s poll`);
  const pollTimer = pollingEnabled ? setInterval(() => {
    if (liveWorker) {
      liveWorker.setGames(NATIVE_GAMES.filter(isGameRunning));
      return;
    }
    const accRunning = isGameRunning("acc");
    if (accRunning) {
      void accBroadcastClient.start().catch((error) => console.error("[ACC Broadcast] Start failed:", error));
    } else if (wasAccRunning) {
      void accBroadcastClient.stop().catch((error) => console.error("[ACC Broadcast] Stop failed:", error));
    }
    wasAccRunning = accRunning;
    trackStop(superviseSource(
      isGameRunning("acc") || (dumpMode && recordingGameId === "acc"),
      "ACC",
      () => new AccSharedMemoryReader({ recordingEnabled: recordingGameId === "acc", ports: backendGameHostPorts }),
      getAccReader,
      setAccReader,
    ));
    trackStop(superviseSource(
      isGameRunning("ac-evo") || (dumpMode && recordingGameId === "ac-evo"),
      "AC Evo",
      () => new AcEvoSharedMemoryReader({ recordingEnabled: recordingGameId === "ac-evo", ports: backendGameHostPorts }),
      getAcEvoReader,
      setAcEvoReader,
    ));
    trackStop(superviseSource(
      isGameRunning("iracing") || (dumpMode && recordingGameId === "iracing"),
      "iRacing",
      () => new IRacingTelemetrySource({
        recordingEnabled: recordingGameId === "iracing",
        // Dump mode only: raw irsdk memory is copied alongside the unchanged reader.
        reader: recordingGameId === "iracing"
          ? new IRacingRawDumpReader(new IRacingSdkReader(), iracingRecorder, new RawSectionTap(IRACING_MEMORY_MAP_NAME))
          : undefined,
        ports: backendGameHostPorts,
        registerIdentity: dumpMode ? undefined : (session) => registerLiveIRacingIdentity(backendGameHostPorts.identities, session),
        onSnapshot: dumpMode ? undefined : (snapshot, frameTimeMs) => iracingCaptureManager.observe(snapshot, frameTimeMs),
      }),
      getIracingSource,
      setIracingSource,
    ));
    trackStop(superviseSource(
      isGameRunning("raceroom") || recordingGameId === "raceroom", "RaceRoom",
      () => new RaceRoomTelemetrySource({ recordingEnabled: recordingGameId === "raceroom", ports: backendGameHostPorts }),
      getRaceRoomSource, setRaceRoomSource,
    ));
    trackStop(superviseSource(
      isGameRunning("ams2") || recordingGameId === "ams2", "AMS2",
      () => new AMS2TelemetrySource({ recordingEnabled: recordingGameId === "ams2", ports: backendGameHostPorts }),
      getAms2Source, setAms2Source,
    ));
    trackStop(superviseSource(
      isGameRunning("lmu") || recordingGameId === "lmu",
      recordingGameId === "lmu" && !isGameRunning("lmu") ? "LMU recording" : "LMU",
      () => new LMUTelemetrySource({
        recordingEnabled: recordingGameId === "lmu",
        // Dump mode also copies raw game memory; the production reader is wrapped, not changed.
        reader: recordingGameId === "lmu" ? createLMUDumpReader() : undefined,
        ports: backendGameHostPorts,
      }),
      getLmuSource,
      setLmuSource,
    ));
  }, SOURCE_POLL_MS) : undefined;

  return {
    async stop(): Promise<void> {
      clearInterval(pollTimer);
      const readers = [
        getAccReader(),
        getAcEvoReader(),
        getIracingSource(),
        getLmuSource(),
        getRaceRoomSource(),
        getAms2Source(),
      ];
      setAccReader(null);
      setAcEvoReader(null);
      setIracingSource(null);
      trackStop(accBroadcastClient.stop());
      setLmuSource(null);
      setRaceRoomSource(null);
      setAms2Source(null);
      const stopped = await Promise.allSettled([
        ...pendingStops,
        liveWorker?.shutDown(),
        ...readers.filter(reader => reader !== null).map(async reader => { await reader.stop(); }),
        iracingCaptureManager.stop(),
      ]);
      const failures = stopped.filter(result => result.status === "rejected").map(result => result.reason);
      if (failures.length) throw new AggregateError(failures, "Native source finalization failed");
    },
  };
}

import { format } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import type { IRealtimeKunosMemoryReader } from "@raceiq/game-kunos/memory-reader";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { closeDb } from "@raceiq/db";
import { setActiveExperiment } from "@raceiq/db/active-experiment";
import { initDb } from "@raceiq/db/init";
import { configureDatabaseWriteWorkerTransport, type WriteLeaseResponse } from "@raceiq/db/write-coordination";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { setDashboardPublicationNotifier } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { createPreviewParser } from "@raceiq/backend-core/games/packet-dispatch";
import { registerTrackSegmentsResolver } from "@raceiq/backend-core/live-strategy/segment-tracker";
import { setRacingLineBuildRunner } from "@raceiq/backend-core/racing-line/worker";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { awaitSessionCaptureClosed } from "@raceiq/backend-core/session-capture/direct-recorder";
import { setParentMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import {
  clearStrategyHistory, failOverflowedRecording, flushSessionRecorder, flushSessionRecorderBuffer, handleLiveEngineerMessage,
  livePipelineState, previewLivePacket, recoverDeletedSessions, setLiveIssuesEnabled, setSessionResultFinalizer, stopMaintenanceTasks,
} from "@raceiq/backend-core/telemetry/live-pipeline";
import { subscribe as subscribePipelineEvents } from "@raceiq/event-pipeline";
import { buildRacingLineOnPool } from "@raceiq/lap-replay/server/racing-line-job";
import { getActiveStrategySessionId, publishStrategyChanges, subscribeStrategyHistory } from "@raceiq/race-strategy-core/server";
import { publishRacePlansChanged } from "@raceiq/race-strategy-core/server/race-plan-events";
import { resolveTrackSegments } from "@raceiq/tracks-catalogue/server";
import { initServerGameAdapters } from "../games/init";
import { answerCall, createCaller } from "./calls";
import type { LiveHostCalls, LiveWorkerCalls, LiveWorkerData, LogLevel, MainToWorker, WorkerToMain } from "./protocol";
import { createTelemetryRelay } from "./relay";
import { startLiveSocket, type LiveSocket } from "./socket";

interface LiveWorkerOptions {
  /** Shared memory of the running game unless supplied. */
  memoryReader?: IRealtimeKunosMemoryReader;
  maxPendingFrames?: number;
}

/** About a minute of AC Evo frames, 35 MB, at the highest recording frequency. */
const MAX_PENDING_FRAMES = 6_000;
const STATE_INTERVAL_MS = 250;
const HOUSEKEEPING_INTERVAL_MS = 1_000;

function applySettings(): void {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  setRecordingFrequencyHz(settings.recordingFrequencyHz);
  if (settings.wsRefreshRate) wsManager.setRefreshRate(settings.wsRefreshRate);
}

export async function runLiveWorker(options: LiveWorkerOptions = {}): Promise<void> {
  const port = parentPort!;
  const data = workerData as LiveWorkerData;
  const send = (message: WorkerToMain): void => port.postMessage(message);

  for (const level of ["debug", "info", "warn", "error"] satisfies LogLevel[]) {
    console[level] = (...args: unknown[]) => send({ type: "log", level, text: format(...args) });
  }
  console.log = console.info;

  const leaseListeners = new Set<(message: WriteLeaseResponse) => void>();
  const disconnectLeases = configureDatabaseWriteWorkerTransport({
    request: send,
    subscribe(listener) {
      leaseListeners.add(listener);
      return () => leaseListeners.delete(listener);
    },
  });
  const host = createCaller<LiveHostCalls>(send);
  const relay = createTelemetryRelay(send);
  wsManager.setForwarder(relay);
  setActiveExperiment(data.activeExperimentId);

  let publishedState = "";
  const publishState = (): void => {
    const message = { type: "state", state: livePipelineState(), strategySessionId: getActiveStrategySessionId() } satisfies WorkerToMain;
    const serialized = JSON.stringify(message);
    if (serialized === publishedState) return;
    publishedState = serialized;
    send(message);
  };

  // Main must see this pipeline as active before it can hand the lock to maintenance work.
  setParentMaintenanceLock(async (operation) => {
    publishState();
    const lockId = await host.call("acquireMaintenanceLock");
    try {
      return await operation();
    } finally {
      publishState();
      send({ type: "maintenance-lock-release", lockId });
    }
  });
  setSessionResultFinalizer((sessionId, gameId) => host.call("finalizeSessionResult", sessionId, gameId));
  setDashboardPublicationNotifier(() => send({ type: "dashboard-updated" }));
  registerDriverProfileLapNotifier((gameId) => send({ type: "driver-profile-lap", gameId }));
  setRacingLineBuildRunner(buildRacingLineOnPool);
  registerTrackSegmentsResolver(async (gameId, trackIdentity) => (await resolveTrackSegments(trackIdentity, gameId)).segments);

  let applyingHostEvent = false;
  subscribeStrategyHistory((event) => {
    if (!applyingHostEvent) send({ type: "strategy-history", event });
  });
  subscribePipelineEvents({}, (event) => {
    if (event.durable || relay.demand.devEvents) send({ type: "pipeline-event", event });
  });

  let reader: AcEvoSharedMemoryReader | null = null;
  let socket: LiveSocket | null = null;
  const timers: ReturnType<typeof setInterval>[] = [];

  const calls: LiveWorkerCalls = {
    recoverDeletedSessions,
    clearStrategyHistory,
    awaitSessionCaptureClosed,
    getDebugBuffers: async () => reader?.getDebugBuffers() ?? null,
  };

  const start = async (): Promise<void> => {
    initGameAdapters(featureFlags().gt7);
    initServerGameAdapters();
    applySettings();
    setLiveIssuesEnabled(data.liveIssuesEnabled);
    await initDb();
    await hydrateDiscoveredAcEvoCars();
    await hydrateDiscoveredAcEvoTracks();
    try {
      socket = await startLiveSocket(data);
    } catch (error) {
      console.error("[LiveWorker] Live socket unavailable; clients use /ws:", error);
    }
    timers.push(
      setInterval(publishState, STATE_INTERVAL_MS),
      setInterval(() => {
        flushSessionRecorderBuffer();
        wsManager.expireIdleFrame();
      }, HOUSEKEEPING_INTERVAL_MS),
    );
    const parsePreview = createPreviewParser("ac-evo");
    reader = new AcEvoSharedMemoryReader({
      memoryReader: options.memoryReader,
      ports: backendGameHostPorts,
      maxPendingFrames: options.maxPendingFrames ?? MAX_PENDING_FRAMES,
      onOverflow: failOverflowedRecording,
      onStalledFrame(frame, frameTimeMs, liveOnly) {
        const packet = parsePreview(frame, frameTimeMs);
        if (packet) previewLivePacket(packet, frameTimeMs, liveOnly);
      },
    });
    reader.start();
    send({ type: "ready", socketPort: socket?.port ?? null });
  };

  const started = start();

  const stop = async (): Promise<void> => {
    try {
      await started;
      await reader?.stop();
      await flushSessionRecorder();
    } catch (error) {
      console.error("[LiveWorker] Session finalization failed:", error);
    }
    for (const timer of timers) clearInterval(timer);
    stopMaintenanceTasks();
    await socket?.stop();
    publishState();
    disconnectLeases();
    closeDb();
    send({ type: "stopped" });
    port.close();
  };

  port.on("message", (message: MainToWorker) => {
    switch (message.type) {
      case "reply": host.receive(message); break;
      case "call": void started.then(() => answerCall<LiveWorkerCalls>(calls, message, send)); break;
      case "relay-ack": relay.acknowledge(message.demand); break;
      case "settings-saved": applySettings(); break;
      case "active-experiment": setActiveExperiment(message.id); break;
      case "live-issues": setLiveIssuesEnabled(message.enabled); break;
      case "engineer-message": handleLiveEngineerMessage(message.message); break;
      case "strategy-history":
        applyingHostEvent = true;
        publishStrategyChanges([message.event]);
        applyingHostEvent = false;
        break;
      case "race-plans": publishRacePlansChanged(message.gameId); break;
      case "stop": void stop(); break;
      default: for (const listener of leaseListeners) listener(message);
    }
  });
  await started;
}

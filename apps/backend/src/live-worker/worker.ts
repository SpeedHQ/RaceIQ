import { Effect, Schedule } from "effect";
import { parentPort, workerData } from "node:worker_threads";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { closeDb } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { configureDatabaseWriteWorkerTransport, type WriteLeaseResponse } from "@raceiq/db/write-coordination";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { setDashboardPublicationNotifier } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { setExperimentRunForwarder } from "@raceiq/backend-core/experiments/run-service";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { getCurrentDetectedGame } from "@raceiq/backend-core/games/packet-dispatch";
import { getRunningGame, setMirroredGameExited, setMirroredRunningGame } from "@raceiq/backend-core/games/running-game";
import { registerTrackSegmentsResolver } from "@raceiq/backend-core/live-strategy/segment-tracker";
import { setMarkerLapRunner } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { setRacingLineBuildRunner } from "@raceiq/backend-core/racing-line/worker";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { awaitSessionCaptureClosed } from "@raceiq/backend-core/session-capture/direct-recorder";
import { setParentMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import {
  clearStrategyHistory, failOverflowedRecording, flushSessionRecorder, flushSessionRecorderBuffer, handleLiveEngineerMessage,
  livePipelineState, localNativeBindingCandidates, previewLivePacket, recoverDeletedSessions, setLiveIssuesEnabled, setRadioOutput, setSessionResultFinalizer, startMaintenanceTasks, stopMaintenanceTasks,
} from "@raceiq/backend-core/telemetry/live-pipeline";
import { setSessionSourceMutationObserver } from "@raceiq/backend-core/session-capture/source-mutation-activity";
import { subscribeOnlineSync } from "@raceiq/online/server/sync-events";
import { subscribe as subscribePipelineEvents } from "@raceiq/event-pipeline";
import { getActiveStrategySessionId, publishStrategyChanges, subscribeStrategyHistory } from "@raceiq/race-strategy-core/server";
import { publishRacePlansChanged } from "@raceiq/race-strategy-core/server/race-plan-events";
import { resolveTrackSegments } from "@raceiq/tracks-catalogue/server";
import { initServerGameAdapters } from "../games/init";
import { RadioProducer } from "../radio-worker/producer";
import { answerCall, createCaller } from "./calls";
import { engineerCalls } from "./engineer-calls";
import { createFrameQueue } from "./frame-queue";
import type { LiveHostCalls, LiveInputs, LiveWorkerCalls, LiveWorkerData, MainToWorker, NativeGame, UdpAddress, WorkerToMain } from "./protocol";
import { forwardConsole } from "./forward-console";
import { createTelemetryRelay } from "./relay";
import { startLiveSocket, type LiveSocket } from "./socket";
import { createGameSource, type GameSource, type SourceReaders } from "./sources";
import { registerExperimentRunComparator } from "../runtime/experiment-runs";
import { liveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { UdpReceiver } from "../runtime/udp-receiver";
import { isForzaRaceOffPacket } from "@raceiq/game-fm-2023/parser";
import { setLmuOpponentSourceHost } from "@raceiq/backend-core/session-capture/storage-activity";

interface LiveWorkerOptions {
  readers?: SourceReaders;
  maxPendingFrames?: number;
  maxPendingBytes?: number;
}

type ControlMessage = Exclude<MainToWorker, WriteLeaseResponse>;
type ControlMessageHandlers = { [Type in ControlMessage["type"]]: (message: Extract<ControlMessage, { type: Type }>) => void };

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

  forwardConsole(send);
  liveScreenStandings.onChange = () => send({ type: "screen-standings-changed" });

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
  registerExperimentRunComparator();
  setExperimentRunForwarder({
    publish: (runId, kind) => send({ type: "experiment-run", runId, kind }),
    liveSessionChanged: (session) => send({ type: "experiment-live-session", session }),
    inPitsChanged: (inPits) => send({ type: "experiment-in-pits", inPits }),
  });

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
  subscribeOnlineSync(() => send({ type: "online-sync" }));
  setSessionSourceMutationObserver((sessionId, active) => send({ type: "source-mutation", sessionId, active }));
  localNativeBindingCandidates.shareRevisionBuffer(data.nativeSourceRevisionBuffer);
  localNativeBindingCandidates.subscribeChanges((sourceRevision) => send({ type: "native-bindings-changed", sourceRevision }));
  registerDriverProfileLapNotifier((gameId) => send({ type: "driver-profile-lap", gameId }));
  setRacingLineBuildRunner((job) => host.call("buildRacingLine", job));
  setMarkerLapRunner((job) => host.call("loadMarkerLap", job));
  const radio = new RadioProducer(handleLiveEngineerMessage);
  setRadioOutput(radio);
  registerTrackSegmentsResolver(async (gameId, trackIdentity) => (await resolveTrackSegments(trackIdentity, gameId)).segments);

  let applyingHostEvent = false;
  subscribeStrategyHistory((event) => {
    if (!applyingHostEvent) send({ type: "strategy-history", event });
  });
  subscribePipelineEvents({}, (event) => {
    if (event.durable || relay.demand.devEvents) send({ type: "pipeline-event", event });
  });

  let nextOpponentSourceId = 0;
  setLmuOpponentSourceHost({
    register(path, kind) {
      const id = nextOpponentSourceId++;
      send({ type: "opponent-source", id, path, kind });
      return () => send({ type: "opponent-source-release", id });
    },
    enqueueIndex: (path) => send({ type: "opponent-index", path }),
  });

  const queue = createFrameQueue(options.maxPendingBytes);
  const sources = new Map<NativeGame, GameSource>();
  const udp = new UdpReceiver({
    schedule(frame, frameTimeMs, process) {
      const gameId = getCurrentDetectedGame()?.id ?? null;
      const raceOff = gameId === "fm-2023" && isForzaRaceOffPacket(frame);
      queue.frame({ gameId, frame, frameTimeMs, process, accepts: () => !raceOff });
    },
  });
  let resumedAddress: UdpAddress | null = null;
  let udpBinding: { address: UdpAddress; bound: Promise<number> } | null = null;

  const startUdp = (address: UdpAddress): Promise<number> => {
    if (udpBinding?.address.port === address.port && udpBinding.address.hostname === address.hostname) return udpBinding.bound;
    const binding = { address, bound: udp.start(address.port, address.hostname) };
    udpBinding = binding;
    void binding.bound.catch(() => { if (udpBinding === binding) udpBinding = null; });
    return binding.bound;
  };
  /** Takes back the port of the previous worker, which Windows may release late. */
  const rebindUdp = (address: UdpAddress): void => {
    resumedAddress = address;
    void startUdp(address).catch((error) => {
      console.error("[LiveWorker] UDP is unavailable; trying again:", error);
      return Effect.runPromise(Effect.retry(Effect.tryPromise(() => startUdp(address)), {
        schedule: Schedule.spaced("2 seconds"),
        while: () => resumedAddress === address,
      }));
    }).catch(() => {});
  };
  const stopUdp = async (): Promise<void> => {
    resumedAddress = null;
    await udpBinding?.bound.catch(() => {});
    udpBinding = null;
    await udp.stop();
    send({ type: "udp-counters", counters: udp.counters });
  };

  const stopSource = async (game: NativeGame, source: GameSource): Promise<void> => {
    sources.delete(game);
    try {
      await source.stop();
      await queue.task(() => backendGameHostPorts.ingest.finalizeActiveSession(game));
    } catch (error) {
      console.error(`[LiveWorker] ${game} source stop failed:`, error);
    }
    publishState();
  };
  const startSource = (game: NativeGame): void => {
    try {
      const source = createGameSource(game, { readers: options.readers ?? {}, queue, maxPendingFrames: options.maxPendingFrames, send });
      source.start();
      sources.set(game, source);
    } catch (error) {
      console.error(`[LiveWorker] ${game} source start failed:`, error);
    }
  };

  /** One change at a time: the previous game's session closes before the next game is read. */
  let transition = Promise.resolve();
  const applyInputs = ({ games, runningGameId }: LiveInputs): Promise<void> => {
    transition = transition.then(async () => {
      const previousGameId = getRunningGame()?.id ?? null;
      setMirroredRunningGame(runningGameId);
      for (const [game, source] of [...sources]) {
        if (games.includes(game)) continue;
        setMirroredGameExited(game, true);
        await stopSource(game, source);
      }
      for (const game of games) {
        setMirroredGameExited(game, false);
        if (sources.has(game)) sources.get(game)!.keepAlive?.();
        else startSource(game);
      }
      if (runningGameId === null && previousGameId !== null) await queue.task(() => udp.gameChanged(null));
    });
    return transition;
  };

  let socket: LiveSocket | null = null;
  const timers: ReturnType<typeof setInterval>[] = [];

  const calls: LiveWorkerCalls = {
    recoverDeletedSessions,
    clearStrategyHistory,
    awaitSessionCaptureClosed,
    listNativeBindingCandidates: async () => localNativeBindingCandidates.list(),
    resolveNativeBindingCandidate: async (candidateId, expectedBindingRevision) =>
      localNativeBindingCandidates.resolve(candidateId, expectedBindingRevision),
    consumeNativeBindingCandidate: async (candidateId, sourceRevision) =>
      localNativeBindingCandidates.consume(candidateId, sourceRevision),
    getDebugBuffers: async (game) => sources.get(game)?.getDebugBuffers?.() ?? null,
    startUdp(address) {
      resumedAddress = null;
      return startUdp(address);
    },
    stopUdp,
    ...engineerCalls,
    screenStandingsRead: async (read) => liveScreenStandings.read(read),
    screenStandingsState: async () => liveScreenStandings.state,
    screenStandingsQuestion: async () => liveScreenStandings.questionAsked(),
  };

  const start = async (): Promise<void> => {
    initGameAdapters(featureFlags());
    initServerGameAdapters(featureFlags());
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
    startMaintenanceTasks();
    timers.push(
      setInterval(() => {
        publishState();
        if (udpBinding) send({ type: "udp-counters", counters: udp.counters });
      }, STATE_INTERVAL_MS),
      setInterval(() => {
        flushSessionRecorderBuffer();
        wsManager.expireIdleFrame();
      }, HOUSEKEEPING_INTERVAL_MS),
    );
    if (data.inputs.udp) rebindUdp(data.inputs.udp);
    await applyInputs(data.inputs);
    send({ type: "ready", socketPort: socket?.port ?? null });
  };

  const started = start();

  const stop = async (): Promise<void> => {
    try {
      await started;
      await stopUdp();
      await transition;
      for (const [game, source] of [...sources]) await stopSource(game, source);
      await queue.task(flushSessionRecorder);
    } catch (error) {
      console.error("[LiveWorker] Session finalization failed:", error);
    }
    for (const timer of timers) clearInterval(timer);
    stopMaintenanceTasks();
    await socket?.stop();
    publishState();
    radio.connectPort(null);
    disconnectLeases();
    closeDb();
    send({ type: "stopped" });
    port.close();
  };

  const handlers: ControlMessageHandlers = {
    reply: (message) => host.receive(message),
    call: (message) => { void started.then(() => answerCall<LiveWorkerCalls>(calls, message, send)); },
    "relay-ack": (message) => { relay.acknowledge(message.demand); },
    "relay-demand": (message) => { relay.updateDemand(message.demand); },
    "settings-saved": () => {
      applySettings();
      liveScreenStandings.settingsChanged();
    },
    "live-issues": (message) => { setLiveIssuesEnabled(message.enabled); },
    "radio-port": (message) => radio.connectPort(message.port),
    "strategy-history": (message) => {
      applyingHostEvent = true;
      publishStrategyChanges([message.event]);
      applyingHostEvent = false;
    },
    "race-plans": (message) => { publishRacePlansChanged(message.gameId); },
    inputs: (message) => { void started.then(() => applyInputs(message.inputs)); },
    stop: () => { void stop(); },
  };

  port.on("message", (message: MainToWorker) => {
    const handle = (handlers as Partial<Record<string, (message: MainToWorker) => void>>)[message.type];
    if (handle) handle(message);
    else for (const listener of leaseListeners) listener(message as WriteLeaseResponse);
  });
  await started;
}

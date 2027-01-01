import { Worker, type MessagePort } from "node:worker_threads";
import { Effect, Fiber } from "effect";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import { subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { client } from "@raceiq/db";
import { createDatabaseWriteLeaseAuthority, type WriteLeaseRequest } from "@raceiq/db/write-coordination";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { liveSourceStopped, mirrorInPits, mirrorLiveSession, publishExperimentRun } from "@raceiq/backend-core/experiments/run-service";
import { reconcileSessionResult } from "@raceiq/backend-core/race-results/reconcile";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { beginSessionSourceMutation } from "@raceiq/backend-core/session-capture/source-mutation-activity";
import { notifyOnlineSync } from "@raceiq/online/server/sync-events";
import { withSessionCaptureMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import { isSessionActive, liveIssuesEnabled, localNativeBindingCandidates, nativeBindingCandidateHost } from "@raceiq/backend-core/telemetry/live-pipeline";
import { setRemoteLivePipeline, type RemoteLivePipeline, type RemoteLiveState } from "@raceiq/backend-core/telemetry/remote-live-pipeline";
import { clearPaceEvidenceCache, interruptActiveStrategyStints, publishStrategyChanges, setActiveStrategySession, subscribeStrategyHistory } from "@raceiq/race-strategy-core/server";
import { subscribeRacePlans } from "@raceiq/race-strategy-core/server/race-plan-events";
import { notifyDriverProfileLap } from "../driver-profile/runner";
import { getHttpAccess } from "../runtime/http-access";
import { setEngineerWorker } from "../runtime/race-engineer-queries";
import { screenStandingsChanged, setScreenStandingsWorker } from "../runtime/screen-standings";
import { iracingCaptureManager } from "../runtime/iracing-capture";
import { superviseWorker, type WorkerRun } from "../runtime/worker-supervisor";
import { NO_UDP_COUNTERS, type UdpCounters, type UdpSource } from "../runtime/udp-receiver";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { enqueueLmuOpponentIndex } from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { registerActiveLmuOpponentSource } from "@raceiq/backend-core/session-capture/storage-activity";
import { registerLiveIRacingIdentity } from "@raceiq/game-iracing/identity";
import { loadMarkerLapOnPool } from "@raceiq/lap-replay/server/marker-lap-job";
import { buildRacingLineOnPool } from "@raceiq/lap-replay/server/racing-line-job";
import type { RadioWorkerHost } from "../radio-worker/host";
import { answerCall, createCaller } from "./calls";
import type { LiveHostCalls, LiveWorkerCalls, LiveInputs, LiveWorkerData, MainToWorker, NativeGame, RelayDemand, SharedMemoryBuffers, WorkerToMain } from "./protocol";

/** Longer than a pit stop, when Forza sends nothing. */
const UDP_QUIET_MS = 120_000;
const STOP_TIMEOUT_MS = 30_000;
const IDLE_STATE: RemoteLiveState = { session: null, fuelHistory: [], tireWearHistory: [], sessionLaps: [], active: false, recordingSessionIds: [] };

interface LiveWorkerHostOptions {
  createWorker?(data: LiveWorkerData): Worker;
  /** Port clients use for `/ws`. */
  mainHttpPort?: number;
  /** Where the worker sends lines and beeps without passing through this thread. */
  radio?: Pick<RadioWorkerHost, "openLiveChannel" | "subscribeWorkerChange">;
}

type PipelineMessage = Exclude<WorkerToMain, WriteLeaseRequest>;
type PipelineMessageHandlers = { [Type in PipelineMessage["type"]]: (message: Extract<PipelineMessage, { type: Type }>) => void };

function createLiveWorker(workerData: LiveWorkerData): Worker {
  return new Worker(IS_COMPILED ? "./apps/backend/src/live-worker/entry.ts" : new URL("./entry.ts", import.meta.url), { workerData });
}

function relayDemand(): RelayDemand {
  return {
    devTelemetry: wsManager.wantsDevTelemetry,
    devState: wsManager.wantsDevState,
    devEvents: wsManager.wantsDevEvents,
    lmuContext: wsManager.wantsLmuContext,
  };
}

/** Runs one worker until it exits. */
class LiveWorkerRun implements WorkerRun {
  readonly exited: Promise<void>;
  private readonly worker: Worker;
  readonly calls;
  private readonly authority;
  private readonly unsubscribes: (() => void)[];
  private readonly heldLocks = new Map<number, () => void>();
  private nextLockId = 0;
  private alive = true;
  private stopping = false;
  private applyingWorkerEvent = false;
  private identity = "";
  private socketPort: number | null = null;
  private advertised = false;
  private readonly opponentSources = new Map<number, () => void>();
  private readonly sourceMutations = new Map<number, () => void>();
  private readonly onUdpCounters: (counters: UdpCounters) => void;
  private strategySessionId: number | null = null;

  constructor(worker: Worker, onUdpCounters: (counters: UdpCounters) => void) {
    this.worker = worker;
    this.onUdpCounters = onUdpCounters;
    this.calls = createCaller<LiveWorkerCalls>((request) => this.post(request));
    this.authority = createDatabaseWriteLeaseAuthority((message) => this.post(message), client, "live worker");
    this.unsubscribes = [
      wsManager.subscribeDemand(() => this.postDemand()),
      subscribeSettingsSaved(() => this.post({ type: "settings-saved" })),
      subscribeRacePlans((gameId) => this.post({ type: "race-plans", gameId })),
      subscribeStrategyHistory((event) => {
        if (!this.applyingWorkerEvent) this.post({ type: "strategy-history", event });
      }),
    ];
    this.postDemand();
    setRemoteLivePipeline(this.pipeline);
    setEngineerWorker({
      engineerBrief: (plan) => this.calls.call("engineerBrief", plan),
      engineerQuery: (tool, args, context) => this.calls.call("engineerQuery", tool, args, context),
      engineerLapInfo: () => this.calls.call("engineerLapInfo"),
    });
    setScreenStandingsWorker({
      read: (read) => this.calls.call("screenStandingsRead", read),
      state: () => this.calls.call("screenStandingsState"),
      // The question itself reports a stopped worker.
      questionAsked: () => { this.calls.call("screenStandingsQuestion").catch(() => {}); },
    });
    const { promise, resolve } = Promise.withResolvers<void>();
    this.exited = promise;
    worker.on("message", (message: WorkerToMain) => this.receive(message));
    worker.on("error", (error) => console.error("[LiveWorker] Worker failed:", error));
    worker.on("exit", (code) => { void this.cleanUp(code).then(resolve); });
  }

  stop(): void {
    this.stopping = true;
    this.post({ type: "stop" });
  }

  terminate(): void {
    void this.worker.terminate();
  }

  /** Clients switch to the worker's socket while it is advertised. */
  advertise(active: boolean): void {
    this.advertised = active;
    if (this.alive) wsManager.setLiveSocketPort(active ? this.socketPort : null);
  }

  attachRadio(port: MessagePort | null): void {
    if (this.alive) this.worker.postMessage({ type: "radio-port", port } satisfies MainToWorker, port ? [port] : []);
  }

  post(message: MainToWorker): void {
    if (this.alive) this.worker.postMessage(message);
  }

  private postDemand(): void {
    this.post({ type: "relay-demand", demand: relayDemand() });
  }

  private readonly pipeline: RemoteLivePipeline & { state: RemoteLiveState } = {
    state: IDLE_STATE,
    recoverDeletedSessions: async (sessionIds) =>
      this.pipeline.state.recordingSessionIds.some((id) => sessionIds.includes(id)) && this.calls.call("recoverDeletedSessions", sessionIds),
    clearStrategyHistory: (sessionId, driverKey) => this.calls.call("clearStrategyHistory", sessionId, driverKey),
    awaitSessionCaptureClosed: async (sessionId) =>
      !this.pipeline.state.recordingSessionIds.includes(sessionId) || this.calls.call("awaitSessionCaptureClosed", sessionId),
    setLiveIssuesEnabled: (enabled) => this.post({ type: "live-issues", enabled }),
    listNativeBindingCandidates: () => this.calls.call("listNativeBindingCandidates"),
    resolveNativeBindingCandidate: (candidateId, expectedBindingRevision) =>
      this.calls.call("resolveNativeBindingCandidate", candidateId, expectedBindingRevision),
    consumeNativeBindingCandidate: (candidateId, sourceRevision) =>
      this.calls.call("consumeNativeBindingCandidate", candidateId, sourceRevision),
  };

  private readonly hostCalls: LiveHostCalls = {
    acquireMaintenanceLock: () => {
      const { promise: acquired, resolve: grant } = Promise.withResolvers<number>();
      void withSessionCaptureMaintenanceLock(async () => {
        if (!this.alive) return;
        const { promise: released, resolve: release } = Promise.withResolvers<void>();
        const lockId = this.nextLockId++;
        this.heldLocks.set(lockId, release);
        grant(lockId);
        await released;
      });
      return acquired;
    },
    finalizeSessionResult: async (sessionId, gameId) => { await reconcileSessionResult(sessionId, gameId); },
    buildRacingLine: buildRacingLineOnPool,
    loadMarkerLap: loadMarkerLapOnPool,
  };

  private readonly handlers: PipelineMessageHandlers = {
    reply: (message) => this.calls.receive(message),
    call: (message) => { void answerCall<LiveHostCalls>(this.hostCalls, message, (reply) => this.post(reply)); },
    ready: (message) => {
      this.socketPort = message.socketPort;
      this.advertise(this.advertised);
    },
    "udp-counters": (message) => this.onUdpCounters(message.counters),
    "opponent-source": (message) => { this.opponentSources.set(message.id, registerActiveLmuOpponentSource(message.path, message.kind)); },
    "opponent-source-release": (message) => this.releaseOpponentSource(message.id),
    "opponent-index": (message) => { enqueueLmuOpponentIndex(message.path); },
    state: (message) => this.applyState(message.state, message.strategySessionId),
    relay: (message) => {
      wsManager.recordRemotePackets(message.packets, message.samples);
      if (message.update.schema || message.update.frame) wsManager.publishRemoteTelemetry(message.update);
      if (message.devPacket) wsManager.stageDevTelemetry(message.devPacket);
      this.post({ type: "relay-ack", demand: relayDemand() });
    },
    "maintenance-lock-release": (message) => this.releaseLock(message.lockId),
    "experiment-run": (message) => { void publishExperimentRun(message.runId, message.kind); },
    "experiment-live-session": (message) => mirrorLiveSession(message.session),
    "experiment-in-pits": (message) => mirrorInPits(message.inPits),
    log: (message) => console[message.level](message.text),
    stopped: () => this.terminate(),
    idle: () => { wsManager.clearRemoteTelemetry(); },
    notification: (message) => {
      if (message.payload.type === "session-laps") clearPaceEvidenceCache();
      wsManager.broadcastNotification(message.payload);
    },
    "lmu-context": (message) => { wsManager.publishRemoteLmuContext(message.context); },
    "iracing-logging": (message) => { iracingCaptureManager.observe(message, message.frameTimeMs); },
    "iracing-identity": (message) => {
      void registerLiveIRacingIdentity(backendGameHostPorts.identities, message.identity)
        .catch((error) => console.error("[LiveWorker] iRacing identity refresh failed:", error));
    },
    "dev-state": (message) => { wsManager.broadcastDevState(message.payload); },
    "pipeline-event": (message) => {
      if (message.event.durable) wsManager.broadcastNotification({ type: "pipeline-event", event: message.event });
      wsManager.broadcastDevEvent(message.event);
    },
    "strategy-history": (message) => {
      this.applyingWorkerEvent = true;
      publishStrategyChanges([message.event]);
      this.applyingWorkerEvent = false;
    },
    "screen-standings-changed": () => screenStandingsChanged(),
    "dashboard-updated": () => {
      wsManager.notifyDashboardUpdated();
      notifyOnlineSync();
    },
    "online-sync": () => notifyOnlineSync(),
    "native-bindings-changed": (message) => localNativeBindingCandidates.announce(message.sourceRevision),
    "source-mutation": (message) => {
      if (message.active) this.sourceMutations.set(message.sessionId, beginSessionSourceMutation(message.sessionId));
      else this.releaseSourceMutation(message.sessionId);
    },
    "driver-profile-lap": (message) => { notifyDriverProfileLap(message.gameId); },
  };

  private receive(message: WorkerToMain): void {
    const handle = (this.handlers as Partial<Record<string, (message: WorkerToMain) => void>>)[message.type];
    if (handle) handle(message);
    else this.authority.receive(message as WriteLeaseRequest);
  }

  private releaseLock(lockId: number): void {
    this.heldLocks.get(lockId)?.();
    this.heldLocks.delete(lockId);
  }

  private releaseOpponentSource(id: number): void {
    this.opponentSources.get(id)?.();
    this.opponentSources.delete(id);
  }

  private releaseSourceMutation(sessionId: number): void {
    this.sourceMutations.get(sessionId)?.();
    this.sourceMutations.delete(sessionId);
  }

  private applyState(state: RemoteLiveState, strategySessionId: number | null): void {
    if (strategySessionId !== this.strategySessionId) {
      this.strategySessionId = strategySessionId;
      setActiveStrategySession(strategySessionId);
    }
    this.pipeline.state = state;
    const identity = state.session ? `${state.session.carId}:${state.session.trackId}` : "";
    if (identity === this.identity) return;
    this.identity = identity;
    // The session decides whether the worker or this thread answers.
    screenStandingsChanged();
    if (state.session?.gameId !== "ac-evo") return;
    // The worker may have just named this car or track; main keeps its own catalogue.
    void Promise.all([hydrateDiscoveredAcEvoCars(), hydrateDiscoveredAcEvoTracks()])
      .catch((error) => console.error("[LiveWorker] AC Evo identity refresh failed:", error));
  }

  private async cleanUp(code: number): Promise<void> {
    this.alive = false;
    const crashed = !this.stopping;
    if (crashed) console.error(`[LiveWorker] Worker exited unexpectedly (${code}); restarting`);
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    this.calls.close("Live worker exited");
    setRemoteLivePipeline(null);
    setEngineerWorker(null);
    setScreenStandingsWorker(null);
    if (this.strategySessionId !== null) setActiveStrategySession(null);
    wsManager.setLiveSocketPort(null);
    wsManager.clearRemoteTelemetry();
    for (const lockId of [...this.heldLocks.keys()]) this.releaseLock(lockId);
    for (const id of [...this.opponentSources.keys()]) this.releaseOpponentSource(id);
    for (const sessionId of [...this.sourceMutations.keys()]) this.releaseSourceMutation(sessionId);
    localNativeBindingCandidates.invalidate();
    try {
      await this.authority.workerExited();
      await this.authority.stop();
      await liveSourceStopped();
      if (crashed && !isSessionActive()) await interruptActiveStrategyStints();
    } catch (error) {
      console.error("[LiveWorker] Cleanup after worker exit failed:", error);
    }
  }
}

/** Keeps the live worker running, and tells it which games and UDP port to read. */
export class LiveWorkerHost implements UdpSource {
  counters: UdpCounters = NO_UDP_COUNTERS;
  private readonly options: LiveWorkerHostOptions;
  private supervisor: Fiber.Fiber<void> | null = null;
  private run: LiveWorkerRun | null = null;
  private unsubscribeRadio: (() => void) | null = null;
  private nextRun = Promise.withResolvers<LiveWorkerRun>();
  /** Totals of the runs before this one, so counters never go back. */
  private earlierCounters: UdpCounters = NO_UDP_COUNTERS;
  private inputs: LiveInputs = { games: [], runningGameId: null, udp: null };
  private lastUdpTelemetryAt = -Infinity;

  constructor(options: LiveWorkerHostOptions = {}) {
    this.options = options;
  }

  /** Starts the worker. Name the inputs first, or change them at any time. */
  launch(): void {
    if (this.supervisor) return;
    this.unsubscribeRadio = this.options.radio?.subscribeWorkerChange(() => this.attachRadio()) ?? null;
    this.supervisor = Effect.runFork(superviseWorker({
      label: "LiveWorker",
      stopTimeoutMs: STOP_TIMEOUT_MS,
      start: () => this.startRun(),
      ended: () => {
        this.run = null;
        this.nextRun = Promise.withResolvers();
      },
    }));
  }

  async shutDown(): Promise<void> {
    if (this.supervisor) await Effect.runPromise(Fiber.interrupt(this.supervisor));
    this.supervisor = null;
    this.run = null;
    this.unsubscribeRadio?.();
    this.unsubscribeRadio = null;
  }

  /** Repeat while games run: a source that failed to start is tried again. */
  setGames(games: readonly NativeGame[]): void {
    if (games.length === 0 && this.inputs.games.length === 0) return;
    this.updateInputs({ games });
  }

  gameChanged(runningGameId: string | null): void {
    this.updateInputs({ runningGameId });
  }

  async start(port: number, hostname: string): Promise<number> {
    const udp = { port, hostname };
    this.inputs = { ...this.inputs, udp };
    const run = this.run ?? await this.nextRun.promise;
    return run.calls.call("startUdp", udp);
  }

  async stop(): Promise<void> {
    this.inputs = { ...this.inputs, udp: null };
    await this.run?.calls.call("stopUdp").catch(() => {});
  }

  async getDebugBuffers(game: NativeGame): Promise<SharedMemoryBuffers | null> {
    const buffers = await this.run?.calls.call("getDebugBuffers", game).catch(() => null);
    return buffers ? {
      physics: Buffer.from(buffers.physics),
      graphics: Buffer.from(buffers.graphics),
      staticData: Buffer.from(buffers.staticData),
    } : null;
  }

  private updateInputs(change: Partial<LiveInputs>): void {
    this.inputs = { ...this.inputs, ...change };
    this.run?.post({ type: "inputs", inputs: this.inputs });
    this.advertise();
  }

  private receiveCounters(current: UdpCounters): void {
    const earlier = this.earlierCounters;
    const counters = {
      ...current,
      totalPackets: earlier.totalPackets + current.totalPackets,
      droppedPackets: earlier.droppedPackets + current.droppedPackets,
      acceptedPackets: earlier.acceptedPackets + current.acceptedPackets,
    };
    if (counters.acceptedPackets > this.counters.acceptedPackets) this.lastUdpTelemetryAt = performance.now();
    this.counters = counters;
    this.advertise();
  }

  /** Clients take telemetry from the worker only while it has some, so replays on this thread reach them too. */
  private advertise(): void {
    const { games, runningGameId } = this.inputs;
    this.run?.advertise(games.length > 0 || runningGameId !== null || performance.now() - this.lastUdpTelemetryAt < UDP_QUIET_MS);
  }

  private attachRadio(): void {
    this.run?.attachRadio(this.options.radio?.openLiveChannel() ?? null);
  }

  private startRun(): LiveWorkerRun {
    const createWorker = this.options.createWorker ?? createLiveWorker;
    this.earlierCounters = this.counters;
    this.counters = { ...this.counters, forzaRaceActive: false };
    const run = new LiveWorkerRun(createWorker({
      mainHttpPort: this.options.mainHttpPort ?? getHttpAccess().port,
      authenticated: getHttpAccess().usesSessions,
      liveIssuesEnabled: liveIssuesEnabled(),
      inputs: this.inputs,
      nativeSourceRevisionBuffer: nativeBindingCandidateHost.sourceRevisionBuffer,
    }), (counters) => this.receiveCounters(counters));
    this.run = run;
    this.attachRadio();
    this.advertise();
    this.nextRun.resolve(run);
    return run;
  }
}

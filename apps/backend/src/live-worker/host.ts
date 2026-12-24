import { Worker } from "node:worker_threads";
import { Effect, Fiber } from "effect";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import { subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { client } from "@raceiq/db";
import { getActiveExperiment, subscribeActiveExperiment } from "@raceiq/db/active-experiment";
import { createDatabaseWriteLeaseAuthority } from "@raceiq/db/write-coordination";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { reconcileSessionResult } from "@raceiq/backend-core/race-results/reconcile";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { withSessionCaptureMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import { isSessionActive, liveIssuesEnabled } from "@raceiq/backend-core/telemetry/live-pipeline";
import { setRemoteLivePipeline, type RemoteLivePipeline, type RemoteLiveState } from "@raceiq/backend-core/telemetry/remote-live-pipeline";
import { clearPaceEvidenceCache, interruptActiveStrategyStints, publishStrategyChanges, setActiveStrategySession, subscribeStrategyHistory } from "@raceiq/race-strategy-core/server";
import { subscribeRacePlans } from "@raceiq/race-strategy-core/server/race-plan-events";
import { notifyDriverProfileLap } from "../driver-profile/runner";
import { httpAccess } from "../runtime/http-access";
import type { AcEvoSource } from "../runtime/live-readers";
import { answerCall, createCaller } from "./calls";
import type { LiveHostCalls, LiveWorkerCalls, LiveWorkerData, MainToWorker, SharedMemoryBuffers, WorkerToMain } from "./protocol";

const INITIAL_RESTART_DELAY_MS = 250;
const MAX_RESTART_DELAY_MS = 10_000;
const STABLE_RUN_MS = 60_000;
const STOP_TIMEOUT_MS = 30_000;
const IDLE_STATE: RemoteLiveState = { session: null, fuelHistory: [], tireWearHistory: [], sessionLaps: [], active: false, recordingSessionIds: [] };

interface LiveWorkerHostOptions {
  createWorker?(data: LiveWorkerData): Worker;
  /** Port clients use for `/ws`. */
  mainHttpPort?: number;
}

function createLiveWorker(workerData: LiveWorkerData): Worker {
  return new Worker(IS_COMPILED ? "./apps/backend/src/live-worker/entry.ts" : new URL("./entry.ts", import.meta.url), { workerData });
}

/**
 * A relaunched game gets a new source while the old worker still closes its recording.
 * Main mirrors one worker at a time, so the next one waits.
 */
let previousRunExited: Promise<void> = Promise.resolve();

/** Runs one worker until it exits. */
class LiveWorkerRun {
  readonly exited: Promise<void>;
  private readonly worker: Worker;
  private readonly calls;
  private readonly authority;
  private readonly unsubscribes: (() => void)[];
  private readonly heldLocks = new Map<number, () => void>();
  private nextLockId = 0;
  private alive = true;
  private stopping = false;
  private applyingWorkerEvent = false;
  private identity = "";
  private strategySessionId: number | null = null;

  constructor(worker: Worker) {
    this.worker = worker;
    this.calls = createCaller<LiveWorkerCalls>((request) => this.post(request));
    this.authority = createDatabaseWriteLeaseAuthority((message) => this.post(message), client);
    this.unsubscribes = [
      subscribeSettingsSaved(() => this.post({ type: "settings-saved" })),
      subscribeActiveExperiment((id) => this.post({ type: "active-experiment", id })),
      subscribeRacePlans((gameId) => this.post({ type: "race-plans", gameId })),
      subscribeStrategyHistory((event) => {
        if (!this.applyingWorkerEvent) this.post({ type: "strategy-history", event });
      }),
    ];
    setRemoteLivePipeline(this.pipeline);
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

  getDebugBuffers(): Promise<SharedMemoryBuffers | null> {
    return this.calls.call("getDebugBuffers").then((buffers) => buffers && {
      physics: Buffer.from(buffers.physics),
      graphics: Buffer.from(buffers.graphics),
      staticData: Buffer.from(buffers.staticData),
    });
  }

  private post(message: MainToWorker): void {
    if (this.alive) this.worker.postMessage(message);
  }

  private readonly pipeline: RemoteLivePipeline & { state: RemoteLiveState } = {
    state: IDLE_STATE,
    recoverDeletedSessions: async (sessionIds) =>
      this.pipeline.state.recordingSessionIds.some((id) => sessionIds.includes(id)) && this.calls.call("recoverDeletedSessions", sessionIds),
    clearStrategyHistory: (sessionId, driverKey) => this.calls.call("clearStrategyHistory", sessionId, driverKey),
    awaitSessionCaptureClosed: async (sessionId) =>
      !this.pipeline.state.recordingSessionIds.includes(sessionId) || this.calls.call("awaitSessionCaptureClosed", sessionId),
    setLiveIssuesEnabled: (enabled) => this.post({ type: "live-issues", enabled }),
    handleLiveEngineerMessage: (message) => this.post({ type: "engineer-message", message }),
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
  };

  private receive(message: WorkerToMain): void {
    switch (message.type) {
      case "reply": this.calls.receive(message); break;
      case "call": void answerCall<LiveHostCalls>(this.hostCalls, message, (reply) => this.post(reply)); break;
      case "ready": wsManager.setLiveSocketPort(message.socketPort); break;
      case "state": this.applyState(message.state, message.strategySessionId); break;
      case "relay": {
        wsManager.recordRemotePackets(message.packets, message.samples);
        if (message.update.schema || message.update.frame) wsManager.publishRemoteTelemetry(message.update);
        if (message.devPacket) wsManager.stageDevTelemetry(message.devPacket);
        this.post({
          type: "relay-ack",
          demand: { devTelemetry: wsManager.wantsDevTelemetry, devState: wsManager.wantsDevState, devEvents: wsManager.wantsDevEvents },
        });
        break;
      }
      case "maintenance-lock-release": this.releaseLock(message.lockId); break;
      case "log": console[message.level](message.text); break;
      case "stopped": this.terminate(); break;
      default: this.receiveBroadcast(message);
    }
  }

  private receiveBroadcast(message: Exclude<WorkerToMain, { type: "reply" | "call" | "ready" | "state" | "relay" | "maintenance-lock-release" | "log" | "stopped" }>): void {
    switch (message.type) {
      case "idle": wsManager.clearRemoteTelemetry(); break;
      case "notification":
        if (message.payload.type === "session-laps") clearPaceEvidenceCache();
        wsManager.broadcastNotification(message.payload);
        break;
      case "dev-state": wsManager.broadcastDevState(message.payload); break;
      case "pipeline-event":
        if (message.event.durable) wsManager.broadcastNotification({ type: "pipeline-event", event: message.event });
        wsManager.broadcastDevEvent(message.event);
        break;
      case "strategy-history":
        this.applyingWorkerEvent = true;
        publishStrategyChanges([message.event]);
        this.applyingWorkerEvent = false;
        break;
      case "dashboard-updated": wsManager.notifyDashboardUpdated(); break;
      case "driver-profile-lap": notifyDriverProfileLap(message.gameId); break;
      default: this.authority.receive(message);
    }
  }

  private releaseLock(lockId: number): void {
    this.heldLocks.get(lockId)?.();
    this.heldLocks.delete(lockId);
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
    if (this.strategySessionId !== null) setActiveStrategySession(null);
    wsManager.setLiveSocketPort(null);
    wsManager.clearRemoteTelemetry();
    for (const lockId of [...this.heldLocks.keys()]) this.releaseLock(lockId);
    try {
      await this.authority.workerExited();
      await this.authority.stop();
      if (crashed && !isSessionActive()) await interruptActiveStrategyStints();
    } catch (error) {
      console.error("[LiveWorker] Cleanup after worker exit failed:", error);
    }
  }
}

function stopRun(run: LiveWorkerRun): Effect.Effect<void> {
  return Effect.sync(() => run.stop()).pipe(
    Effect.andThen(Effect.interruptible(Effect.promise(() => run.exited))),
    Effect.timeoutOrElse({
      duration: STOP_TIMEOUT_MS,
      orElse: () => Effect.promise(async () => {
        console.error("[LiveWorker] Worker did not stop in time; terminating it");
        run.terminate();
        await run.exited;
      }),
    }),
  );
}

/** Keeps the AC Evo live worker running while the game runs. */
export class AcEvoLiveWorkerSource implements AcEvoSource {
  private readonly options: LiveWorkerHostOptions;
  private supervisor: Fiber.Fiber<void> | null = null;
  private run: LiveWorkerRun | null = null;

  constructor(options: LiveWorkerHostOptions = {}) {
    this.options = options;
  }

  start(): void {
    this.supervisor ??= Effect.runFork(this.supervise());
  }

  async stop(): Promise<void> {
    if (this.supervisor) await Effect.runPromise(Fiber.interrupt(this.supervisor));
    this.supervisor = null;
  }

  async getDebugBuffers(): Promise<SharedMemoryBuffers | null> {
    return await this.run?.getDebugBuffers().catch(() => null) ?? null;
  }

  private supervise(): Effect.Effect<void> {
    const startRun = Effect.sync(() => {
      const createWorker = this.options.createWorker ?? createLiveWorker;
      this.run = new LiveWorkerRun(createWorker({
        mainHttpPort: this.options.mainHttpPort ?? httpAccess.port,
        authenticated: httpAccess.usesSessions,
        activeExperimentId: getActiveExperiment(),
        liveIssuesEnabled: liveIssuesEnabled(),
      }));
      previousRunExited = this.run.exited;
      return this.run;
    });
    const runOnce = Effect.scoped(Effect.gen(function* () {
      yield* Effect.promise(() => previousRunExited);
      const run = yield* Effect.acquireRelease(startRun, stopRun);
      yield* Effect.promise(() => run.exited);
    }));
    return Effect.gen(function* () {
      let delayMs = INITIAL_RESTART_DELAY_MS;
      while (true) {
        const startedAt = performance.now();
        yield* runOnce;
        if (performance.now() - startedAt > STABLE_RUN_MS) delayMs = INITIAL_RESTART_DELAY_MS;
        yield* Effect.sleep(delayMs);
        delayMs = Math.min(delayMs * 2, MAX_RESTART_DELAY_MS);
      }
    });
  }
}

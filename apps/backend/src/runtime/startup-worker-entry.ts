import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import type { DashboardPublicationHooks } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../games/init";
import { closeDb } from "@raceiq/db";
import { startDashboardProcessor, type DashboardProcessorHandle } from "@raceiq/backend-core/session-capture/dashboard-processor";
import { setRecordingOwner } from "@raceiq/backend-core/session-capture/recording-owner";
import { setDashboardPublicationNotifier } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { initMotecTargets } from "../games/motec-init";
import { replayStaleSessions } from "@raceiq/backend-core/session-capture/reconcile";
import { backfillLapConditions, backfillSessionStrategies, runF1RecordingPass, subscribeStrategyHistory } from "@raceiq/race-strategy-core/server";
import { ALL_DETECTOR_IDS, STARTUP_QUEUE } from "./startup-jobs";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import { countStaleSessions, deleteEmptySessions, getSessionIdHighWater } from "@raceiq/backend-core/db/session-queries";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { listDiscoveredCars } from "@raceiq/db/discovered-cars";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { injectDiscoveredIRacingIdentity } from "@raceiq/game-iracing-metadata/index";
import { injectDiscoveredLMUIdentity } from "@raceiq/game-lmu-metadata/index";

import { configureDatabaseWriteWorkerTransport, type WriteLeaseRequest, type WriteLeaseResponse } from "@raceiq/db/write-coordination";
import { isRecordingLeaseResponse, RecordingLeaseClient } from "./recording-lease-port";
import { createStartupStageRunner, orderStartupStages, registerStartupStage } from "./startup-stage-runner";
type StartupStageId = keyof typeof startupStages;
const port = parentPort!;
const recordingLeases = new RecordingLeaseClient((message) => port.postMessage(message));
setRecordingOwner({
  acquireLease: () => recordingLeases.acquire(),
  removeReplaced: (replaced) => port.postMessage({ type: "recording-files-replaced", replaced }),
});
/** New sessions join after the same time the compressor waits; a session that records delays the pass until it ends. */
const F1_PASS_INTERVAL_MS = 5 * 60 * 1000;
const F1_PASS_GAMES = ["f1-2025"] as const;
const stopped = Promise.withResolvers<void>();
let stopping = false;
let backgroundTasks: Promise<void>[] = [];
let processor: DashboardProcessorHandle | null = null;
let workerInitialized = false;
let shutdownPromise: Promise<void> | null = null;
let sessionIdHighWater: number | undefined = (workerData as { sessionIdHighWater?: number } | undefined)?.sessionIdHighWater;
const leaseListeners = new Set<(message: WriteLeaseResponse) => void>();
const testPort = (workerData as { workerTestPort?: MessagePort } | undefined)?.workerTestPort;
let testEventSequence = 0;
const testBarriers = new Map<number, () => void>();
testPort?.on("message", (message: { type: string; eventId?: number }) => {
  if (message.type === "release" && message.eventId !== undefined) {
    testBarriers.get(message.eventId)?.();
    testBarriers.delete(message.eventId);
  } else if (message.type === "release-all") {
    for (const release of testBarriers.values()) release();
    testBarriers.clear();
  }
});
const testBarrier = async (event: { type: "candidatePrepared" | "transactionOpen" | "beforeCommit" | "afterCommit"; sessionId: number } | { type: "stageEntered"; stage: StartupStageId | "dashboard" }) => {
  if (!testPort) return;
  const eventId = ++testEventSequence;
  await new Promise<void>((resolve) => {
    testBarriers.set(eventId, resolve);
    testPort.postMessage({ ...event, eventId });
  });
};
const publicationHooks: DashboardPublicationHooks | undefined = testPort ? {
  candidatePrepared: (sessionId) => testBarrier({ type: "candidatePrepared", sessionId }),
  transactionOpen: (sessionId) => testBarrier({ type: "transactionOpen", sessionId }),
  beforeCommit: (sessionId) => testBarrier({ type: "beforeCommit", sessionId }),
  afterCommit: (sessionId) => testBarrier({ type: "afterCommit", sessionId }),
} : undefined;
const disconnectLeaseTransport = configureDatabaseWriteWorkerTransport({
  request: (message: WriteLeaseRequest) => port.postMessage(message),
  subscribe(listener) {
    leaseListeners.add(listener);
    return () => leaseListeners.delete(listener);
  },
});
port.on("message", (message: { type: string; requestId?: number }) => {
  if (message.type === "stop") {
    stopWork();
    if (workerInitialized) void shutdown();
  } else if (message.type.startsWith("write-lease-")) {
    for (const listener of leaseListeners) listener(message as WriteLeaseResponse);
  } else if (isRecordingLeaseResponse(message)) {
    recordingLeases.receive(message);
  }
});
let channelClosed = false;
port.on("close", () => {
  channelClosed = true;
  stopWork();
  for (const listener of leaseListeners) listener({ type: "write-lease-channel-closed", reason: "Startup worker lease channel closed" });
  if (workerInitialized) void shutdown();
});

function stopWork(): void {
  stopping = true;
  recordingLeases.close();
  stopped.resolve();
}

async function nextF1Pass(): Promise<void> {
  const due = Promise.withResolvers<void>();
  const timer = setTimeout(due.resolve, F1_PASS_INTERVAL_MS);
  await Promise.race([stopped.promise, due.promise]);
  clearTimeout(timer);
}

/** F1 sessions get their conditions, stints and insights from the pass that rewrites their recording, unless that failed. */
async function backfillDerivedRows(): Promise<void> {
  const lapConditionsBackfill = backfillLapConditions(undefined, () => stopping, F1_PASS_GAMES).then(
    (counts) => { if (!stopping) console.log("[LapConditionsBackfill] Complete:", counts); },
    (error) => { if (!stopping) console.warn("[LapConditionsBackfill] Failed:", error); },
  );
  const counts = await backfillSessionStrategies((reprocessed) => {
    if (!stopping) port.postMessage({ type: "lap-reprocessed", reprocessed });
  }, () => stopping, F1_PASS_GAMES).finally(() => lapConditionsBackfill);
  console.log("[StrategyBackfill] Complete:", counts);
}

/** Repeats for the rest of the run, because sessions recorded now are converted once they have settled. */
async function keepF1RecordingsCurrent(): Promise<void> {
  const upToDate = new Map<number, string>();
  while (!stopping) {
    const counts = await runF1RecordingPass({
      upToDate,
      shouldStop: () => stopping,
    });
    if (counts.failed > 0 && !stopping) await backfillDerivedRows();
    if (counts.compact + counts.kept + counts.failed + counts.missing > 0) console.log("[F1RecordingPass] Complete:", counts);
    await nextF1Pass();
  }
}

function shutdown(): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  stopWork();
  setDashboardPublicationNotifier(null);
  const processorStop = processor?.stop();
  const stageStop = startupStageRunner.stop();
  testPort?.postMessage({ type: "workerStopping" });
  shutdownPromise = (async () => {
    for (const release of testBarriers.values()) release();
    testBarriers.clear();
    const settled = await Promise.allSettled([stageStop, processorStop, ...backgroundTasks]);
    for (const result of settled) if (result.status === "rejected") console.error("[StartupWorker] Shutdown finalizer failed:", result.reason);
    closeDb();
    disconnectLeaseTransport();
    testPort?.postMessage({ type: "workerStopped" });
    testPort?.close();
    if (!channelClosed) port.postMessage({ type: "stopped" });
    port.close();
  })();
  return shutdownPromise;
}
function formatFailure(error: unknown): string {
  const chain: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current != null; depth++) {
    if (current instanceof Error) {
      chain.push(current.message);
      current = current.cause;
    } else {
      chain.push(String(current));
      break;
    }
  }
  return chain.join(" <- ");
}

const startupStages = {
  "replay-stale": registerStartupStage({
    name: "Stale session replay",
    async run(signal) {
      const counts = await replayStaleSessions((reprocessed) => {
        if (!stopping) port.postMessage({ type: "lap-reprocessed", reprocessed });
      }, sessionIdHighWater, signal);
      const stale = await countStaleSessions(ALL_DETECTOR_IDS, getAllServerGames().map((adapter) => adapter.id));
      return { ...counts, stale };
    },
    isComplete: (counts) => counts.failed === 0 && counts.missingCapture === 0,
    blockedReason(counts) {
      console.log("[SessionRepair] Historical session reconciliation incomplete:", counts);
      return `failed=${counts.failed}, missingCapture=${counts.missingCapture}, stale=${counts.stale}`;
    },
    async onComplete(counts, signal) {
      await deleteEmptySessions({ throughSessionId: sessionIdHighWater });
      if (signal.aborted) return;
      port.postMessage({ type: "clear-stale-sessions" });
      console.log("[SessionRepair] Historical session reconciliation complete:", counts);
    },
  }),
} as const;

const startupOrder = STARTUP_QUEUE.map(({ id }) => id) satisfies readonly StartupStageId[];

const startupStageRunner = createStartupStageRunner(
  orderStartupStages(startupStages, startupOrder),
  (stage, reason, kind) => port.postMessage({
    type: "error",
    task: stage.name,
    error: kind === "blocked" ? `Startup reconciliation incomplete: ${reason}` : reason,
  }),
  (stage) => testBarrier({ type: "stageEntered", stage: stage.id }),
);

async function start(): Promise<void> {
  try {
    initGameAdapters(featureFlags());
    initServerGameAdapters(featureFlags());
    initMotecTargets();
    sessionIdHighWater ??= await getSessionIdHighWater();
    await hydrateDiscoveredAcEvoCars();
    await hydrateDiscoveredAcEvoTracks();
    for (const gameId of ["iracing", "lmu"] as const) {
      const [cars, tracks] = await Promise.all([listDiscoveredCars(gameId), listDiscoveredTracks(gameId)]);
      if (gameId === "iracing") injectDiscoveredIRacingIdentity(cars, tracks);
      else injectDiscoveredLMUIdentity(cars, tracks);
    }
    workerInitialized = true;
    if (stopping) {
      await shutdown();
      return;
    }
    setDashboardPublicationNotifier(() => { if (!stopping) port.postMessage({ type: "publication" }); });
    port.postMessage({ type: "ready" });

    backgroundTasks = [(async () => {
      const complete = await startupStageRunner.run().finally(() => {
        if (!stopping) port.postMessage({ type: "queue-finished" });
      });
      if (!stopping && complete) {
        await testBarrier({ type: "stageEntered", stage: "dashboard" });
        if (stopping) return;
        console.log("[StartupWorker] Starting dashboard processor");
        processor = startDashboardProcessor({ publicationHooks, ...(testPort ? { idleMs: 20 } : {}) });
      }
      if (!stopping) {
        const unsubscribeHistory = subscribeStrategyHistory((event) => {
          if (!stopping) port.postMessage({ type: "strategy-history-updated", event });
        });
        try {
          await backfillDerivedRows();
          await keepF1RecordingsCurrent();
        } finally {
          unsubscribeHistory();
        }
      }
    })()];
    void backgroundTasks[0].then(
      () => {
        if (stopping) void shutdown();
      },
      (error) => {
        port.postMessage({ type: "error", task: "Dashboard processor startup", error: formatFailure(error) });
        if (stopping) void shutdown();
      },
    );
  } catch (error) {
    port.postMessage({ type: "error", task: "Worker initialization", error: formatFailure(error) });
    await shutdown();
  }
}

void start();

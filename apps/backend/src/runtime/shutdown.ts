import { closeDb } from "@raceiq/db";
import { closeDashboardReadDatabase } from "@raceiq/backend-core/db/dashboard-queries";
import { stopDatabaseWriteAuthority } from "@raceiq/db/write-coordination";
import { flushSessionRecorder, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { stopSessionCompressor } from "@raceiq/backend-core/session-capture/compressor";
import { setDataDirShutdownHandler } from "./data-dir-lock";
import { udpListener } from "./udp-listener";
import type { NativeSourceSupervisor } from "./native-sources";
import type { StartupWorkerHandle } from "./startup-worker";
import { stopSessionCaptureSplitManager } from "@raceiq/backend-core/session-capture/split-manager";
import { drainLayoutMigration, stopLayoutMigrationAdmission } from "@raceiq/backend-core/session-capture/layout-migration";

interface ShutdownOptions {
  getNativeSources(): NativeSourceSupervisor | null;
  getStartupWorker(): StartupWorkerHandle | null;
  getOnlineWorker(): { stop(): Promise<void> } | null;
  stopClassificationMigrationWorker?(): Promise<void> | void;
  stopWorkerPool(): Promise<void>;
  stopEventLoopMonitor?(): Promise<void>;
  clearDashboardPublicationNotifications(): void;
  stopLiveEngineerVoicePackChecks?(): void;
  stopAssetPacks?(): Promise<void>;
}

export function installShutdown({
  getNativeSources,
  getStartupWorker,
  getOnlineWorker,
  stopClassificationMigrationWorker,
  stopWorkerPool,
  stopLiveEngineerVoicePackChecks,
  stopEventLoopMonitor,
  stopAssetPacks,
  clearDashboardPublicationNotifications,
}: ShutdownOptions): (signal: NodeJS.Signals) => void {
  let shutdownPromise: Promise<void> | null = null;
  const gracefulShutdown = (signal: NodeJS.Signals): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    console.log(`[Server] Received ${signal} — flushing session recorder...`);
    stopMaintenanceTasks();
    stopLiveEngineerVoicePackChecks?.();
    const assetPacksStop = stopAssetPacks?.();
    stopLayoutMigrationAdmission();
    void stopEventLoopMonitor?.();
    const classificationStop = stopClassificationMigrationWorker?.();
    const startupStop = getStartupWorker()?.stop();
    // Observe rejection immediately while the other ingress owners are draining.
    const startupSettled = Promise.resolve(startupStop).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    const classificationSettled = Promise.resolve(classificationStop).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    const onlineSettled = Promise.resolve().then(() => getOnlineWorker()?.stop())
      .then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    const workerPoolSettled = Promise.resolve().then(stopWorkerPool).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    shutdownPromise = (async () => {
      let failed = false;
      const settle = async (owner: string, drain: () => Promise<unknown>) => {
        try { await drain(); }
        catch (error) { failed = true; console.error(`[Server] ${owner} shutdown failed:`, error); }
      };
      await settle("Layout migration", drainLayoutMigration);
      await settle("Recording maintenance", stopSessionCompressor);
      const ingress = await Promise.allSettled([
        Promise.resolve().then(() => udpListener.stop()),
        Promise.resolve().then(() => getNativeSources()?.stop()),
      ]);
      for (const result of ingress) if (result.status === "rejected") { failed = true; console.error("[Server] Ingress shutdown failed:", result.reason); }
      await settle("Recorder", flushSessionRecorder);
      await settle("Capture splitting", stopSessionCaptureSplitManager);
      await settle("Asset packs", async () => assetPacksStop);
      const startup = await startupSettled;
      if (!startup.ok) { failed = true; console.error("[Server] Startup worker shutdown failed:", startup.error); }
      const classification = await classificationSettled;
      if (!classification.ok) { failed = true; console.error("[Server] Classification migration shutdown failed:", classification.error); }
      const online = await onlineSettled;
      if (!online.ok) console.error("[OnlineWorker] Shutdown grace ended; continuing local capture flush");
      const workerPool = await workerPoolSettled;
      if (!workerPool.ok) { failed = true; console.error("[Server] Worker pool shutdown failed:", workerPool.error); }
      await stopDatabaseWriteAuthority();
      await settle("Dashboard read connection", async () => { closeDashboardReadDatabase(); });
      await settle("Database connections", async () => { closeDb(); });
      clearDashboardPublicationNotifications();
      process.exit(failed ? 1 : 0);
    })();
    return shutdownPromise;
  };
  const onSignal = (signal: NodeJS.Signals) => { void gracefulShutdown(signal).catch((error) => console.error("[Server] Shutdown could not safely finish:", error)); };
  setDataDirShutdownHandler(() => onSignal("SIGINT"));
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  // Absent from raceiq.log after an abrupt stop → native crash or external kill, not a JS exit.
  process.on("exit", (code) => console.log(`[Server] Process exiting with code ${code}`));
  // The dump launcher uses IPC so console/process-tree termination cannot cut off file close.
  process.on("message", (message: unknown) => {
    if (message && typeof message === "object" && "type" in message && message.type === "shutdown") onSignal("SIGINT");
  });
  return onSignal;
}

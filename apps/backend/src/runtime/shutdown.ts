import { closeDb } from "@raceiq/db";
import { closeDashboardReadDatabase } from "@raceiq/backend-core/db/dashboard-queries";
import { stopDatabaseWriteAuthority } from "@raceiq/db/write-coordination";
import { flushSessionRecorder } from "@raceiq/backend-core/telemetry/live-pipeline";
import { stopSessionCompressor } from "@raceiq/backend-core/session-capture/compressor";
import { setDataDirShutdownHandler } from "./data-dir-lock";
import { classifyStdinLine } from "./desktop-host";
import { udpListener } from "./udp-listener";
import type { NativeSourceSupervisor } from "./native-sources";
import type { StartupWorkerHandle } from "./startup-worker";
import { stopSessionCaptureSplitManager } from "../session-capture/split-manager";
import { drainLayoutMigration, stopLayoutMigrationAdmission } from "@raceiq/backend-core/session-capture/layout-migration";

let stdinMessageHandler: ((message: Record<string, unknown>) => void) | null = null;

/** Receives `overlay-*` messages the desktop host writes to stdin. */
export function setStdinMessageHandler(handler: ((message: Record<string, unknown>) => void) | null): void {
  stdinMessageHandler = handler;
}

export interface ShutdownOptions {
  getNativeSources(): NativeSourceSupervisor | null;
  getStartupWorker(): StartupWorkerHandle | null;
  stopClassificationMigrationWorker?(): Promise<void> | void;
  clearDashboardPublicationNotifications(): void;
}

export function installShutdown({
  getNativeSources,
  getStartupWorker,
  stopClassificationMigrationWorker,
  clearDashboardPublicationNotifications,
}: ShutdownOptions): void {
  let shutdownPromise: Promise<void> | null = null;
  const gracefulShutdown = (signal: NodeJS.Signals): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    console.log(`[Server] Received ${signal} — flushing session recorder...`);
    stopLayoutMigrationAdmission();
    const classificationStop = stopClassificationMigrationWorker?.();
    const startupStop = getStartupWorker()?.stop();
    // Observe rejection immediately while the other ingress owners are draining.
    const startupSettled = Promise.resolve(startupStop).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    const classificationSettled = Promise.resolve(classificationStop).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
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
      const startup = await startupSettled;
      if (!startup.ok) { failed = true; console.error("[Server] Startup worker shutdown failed:", startup.error); }
      const classification = await classificationSettled;
      if (!classification.ok) { failed = true; console.error("[Server] Classification migration shutdown failed:", classification.error); }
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
  // The dump launcher uses IPC so console/process-tree termination cannot cut off file close.
  process.on("message", (message: unknown) => {
    if (message && typeof message === "object" && "type" in message && message.type === "shutdown") onSignal("SIGINT");
  });
  // The Windows desktop shell has no SIGTERM and no IPC channel; it writes a line to stdin (or closes it).
  // The overlay-capable host also sends `overlay-*` JSON lines on the same pipe.
  const shutdownOnStdin = process.env.RACEIQ_SHUTDOWN_STDIN === "1";
  if (shutdownOnStdin || process.env.RACEIQ_DESKTOP_OVERLAYS === "1") {
    let pending = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        const classified = classifyStdinLine(line);
        if (!classified) continue;
        if (classified.kind === "shutdown") { if (shutdownOnStdin) onSignal("SIGINT"); }
        else stdinMessageHandler?.(classified.message);
      }
    });
    if (shutdownOnStdin) process.stdin.on("end", () => onSignal("SIGINT"));
  }
}

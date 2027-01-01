import type { MessagePort } from "node:worker_threads";
import { memorySnapshot } from "./system-summary";
import { recoverRecordingDirectoryMove } from "@raceiq/backend-core/session-capture/relocate-recordings";
import { existsSync } from "node:fs";
import { chooseGameCatalogs } from "@raceiq/shared/platform/runtime/game-catalog";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { resolve } from "node:path";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { injectDiscoveredIRacingIdentity } from "@raceiq/game-iracing-metadata/index";
import { registerRaceRoomTrack } from "@raceiq/game-raceroom-metadata/index";
import { injectDiscoveredAMS2Identity } from "@raceiq/game-ams2-metadata/index";
import { injectDiscoveredLMUIdentity } from "@raceiq/game-lmu-metadata/index";
import app from "../routes/index";
import { initServerGameAdapters } from "../games/init";
import { getSessionIdHighWater } from "@raceiq/backend-core/db/session-queries";
import { startGameProcessMonitor } from "@raceiq/backend-core/games/running-game";
import { DB_PATH, client, readClient } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { initializeOnlineFastestLapWinners } from "@raceiq/db/online-fastest-lap-queries";
import { listDiscoveredCars } from "@raceiq/db/discovered-cars";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { setCacheMaxBytes } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { isFirstRun, loadSettings, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { setDumpOnlyTelemetryRouting } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initExperimentRuns } from "./experiment-runs";
import { udpListener } from "./udp-listener";
import { LiveWorkerHost } from "../live-worker/host";
import { setLiveWorker } from "./live-readers";
import { PUBLIC_DIR, ROOT_DIR, IS_COMPILED } from "@raceiq/runtime-config/paths";
import { IS_E2E } from "@raceiq/runtime-config/env";
import { whatsNew } from "@raceiq/backend-core/runtime/update/whats-new";
import { getOnboardingOverride } from "@raceiq/backend-core/runtime/options";
import { openFirstRunDashboard, preventMacSleep } from "@raceiq/backend-core/runtime/desktop";
import { clearHttpPort, startHttpServer } from "./http-server";
import { startNativeSourceSupervisor, type NativeSourceSupervisor } from "./native-sources";
import { iracingCaptureManager } from "./iracing-capture";
import { installShutdown } from "./shutdown";
import { handleOverlayHostClosed, handleOverlayHostMessage, startOverlayHostChannel } from "@raceiq/overlays/server";
import { applyDesktopWindowHostMessage } from "@raceiq/runtime-config/platform/desktop-window";
import { startStartupWorker, type StartupWorkerHandle } from "./startup-worker";
import { expectOnlineWorker, getOnlineService, startOnlineWorker, wakeOnlineWorker } from "../integrations/online";
import { nativeBindingCandidateHost, startMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { OnlineTestPlatformError } from "../integrations/online-test-platform";
import { startMaintenanceJobs, startSyncAndSplitJobs } from "./startup-jobs";
import { startClassificationMigrationWorker, type ClassificationMigrationWorkerHandle } from "@raceiq/backend-core/session-capture/classification-migration-worker";
import { setDashboardPublicationNotifier } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { startTray } from "@raceiq/backend-core/runtime/platform/tray";
import { initMotecTargets } from "../games/motec-init";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { registerTrackSegmentsResolver } from "@raceiq/backend-core/live-strategy/segment-tracker";
import { resolveTrackSegments } from "@raceiq/tracks-catalogue/server";
import { driverCorners } from "../driver-profile/corners/service";
import { notifyDriverProfileLap } from "../driver-profile/runner";
import { createBackendWorkerPool } from "../worker-pool/create";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import { DashboardAuth, setDashboardAuth } from "@raceiq/backend-core/runtime/dashboard-auth";
import { configureHttpAccess, getHttpAccess } from "./http-access";
import { interruptActiveStrategyStints, publishStrategyChanges, subscribeStrategyHistory } from "@raceiq/race-strategy-core/server";
import { readDesktopHostOptions } from "./desktop-host";
import { setStdoutClosedHandler, writeStdout } from "@raceiq/backend-core/runtime/stdout";
import { startDesktopUpdateChannel } from "@raceiq/backend-core/runtime/update/check";
import { chatGptAccounts, directChatGptPilot } from "./chatgpt-subscription-runtime";
import { getChatGptPricing } from "@raceiq/assistant/ai/chatgpt-chat-pricing";
import { startEventLoopMonitor } from "./event-loop-monitor";
import { setMarkerLapRunner } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { setRacingLineBuildRunner } from "@raceiq/backend-core/racing-line/worker";
import { loadMarkerLapOnPool } from "@raceiq/lap-replay/server/marker-lap-job";
import { buildRacingLineOnPool } from "@raceiq/lap-replay/server/racing-line-job";

import { subscribe as subscribePipelineEvents } from "@raceiq/event-pipeline";
import { assetPacks } from "./asset-packs";
import { liveEngineerTtsEngine, liveEngineerVoicePack, startRadio } from "./live-engineer";
import { raceEngineerRadioEvents } from "./race-engineer";
import { closeScreenStandings } from "./screen-standings";
import { radioWorker } from "./radio";
interface BootOptions {
  httpPort?: number;
  udpPort?: number;
  recordingGameId?: string | null;
  testDependencies?: { workerPort: MessagePort };
}

interface RunningServer {
  httpServer: Bun.Server<WSData>;
  httpPort: number;
  udpPort: number;
  dashboardUrl: string;
}

function recordingGameIdFromArgs(args: readonly string[]): string | null {
  const arg = args.find((value) => value.startsWith("--record="));
  return arg ? (arg.split("=")[1] ?? null) : null;
}

/** Dump mode keeps raw copies on this thread, and E2E servers inject telemetry here. */
function usesLiveWorker(recordingGameId: string | null, dumpMode: boolean): boolean {
  if (recordingGameId || dumpMode) return false;
  return (process.env.RACEIQ_LIVE_WORKER ?? (process.env.RACEIQ_E2E === "1" ? "0" : "1")) !== "0";
}

export async function bootServer(options: BootOptions = {}): Promise<RunningServer> {
  chooseGameCatalogs();
  const desktop = readDesktopHostOptions();
  const upgradingAccess = !isFirstRun();
  initGameAdapters(featureFlags());
  initServerGameAdapters(featureFlags());
  const workerPool = createBackendWorkerPool();
  workerPool.onActivityChange("driver-profile", (active) => wsManager.setBackgroundProcessing("driver-profile-laps", active));
  installWorkerPool(workerPool);
  setRacingLineBuildRunner(buildRacingLineOnPool);
  setMarkerLapRunner(loadMarkerLapOnPool);
  // E2E servers never attach to a real game (native sources are off too); polling
  // `tasklist` every second per server saturates CPU when many lanes run in parallel.
  if (process.env.RACEIQ_E2E !== "1") startGameProcessMonitor();
  initMotecTargets();
  registerDriverProfileLapNotifier(notifyDriverProfileLap);
  registerTrackSegmentsResolver(async (gameId, trackIdentity) => (await resolveTrackSegments(trackIdentity, gameId)).segments);
  void getChatGptPricing("boot");

  const assetDir = IS_COMPILED ? PUBLIC_DIR
    : directChatGptPilot && chatGptAccounts ? resolve(ROOT_DIR, "apps", "client", "dist") : null;
  const staticDir = assetDir && existsSync(resolve(assetDir, "index.html")) ? assetDir : null;
  if (staticDir) {
    console.log(`[Server] Serving static assets from ${staticDir}`);
  }
  const devPublicDir = !IS_COMPILED ? PUBLIC_DIR : null;

  if (!desktop) preventMacSleep();

  const httpPort = options.httpPort ?? desktop?.httpPort ?? (Number(process.env.SERVER_PORT) || 3117);
  const onboardingOverride = getOnboardingOverride();
  if (onboardingOverride !== null) {
    console.log(`[Server] Development onboarding override: ${onboardingOverride ? "show" : "skip"}`);
  }

  const recordingGameId = options.recordingGameId === undefined ? recordingGameIdFromArgs(process.argv) : options.recordingGameId;
  const dumpMode = process.argv.includes("--dump-only");
  if (recordingGameId) {
    console.log(`[Server] Recording mode enabled for game: ${recordingGameId}`);
  }

  await initDb();
  while (!(await initializeOnlineFastestLapWinners(200)).complete) await Bun.sleep(0);
  await interruptActiveStrategyStints();
  await initExperimentRuns();
  subscribeStrategyHistory((event) => wsManager.broadcastNotification({ ...event }));
  subscribePipelineEvents({ durable: true }, (event) => wsManager.broadcastNotification({ type: "pipeline-event", event }));
  subscribePipelineEvents({}, (event) => wsManager.broadcastDevEvent(event));
  await recoverRecordingDirectoryMove();
  const auth = await DashboardAuth.create(client, DB_PATH, process.env, false, readClient, getOnlineService());
  await auth.initialize(upgradingAccess);
  setDashboardAuth(auth);
  await configureHttpAccess(auth, httpPort);
  await hydrateDiscoveredAcEvoCars();
  await hydrateDiscoveredAcEvoTracks();

  const [iracingCars, iracingTracks] = await Promise.all([listDiscoveredCars("iracing"), listDiscoveredTracks("iracing")]);
  injectDiscoveredIRacingIdentity(iracingCars, iracingTracks);
  const [lmuCars, lmuTracks] = await Promise.all([listDiscoveredCars("lmu"), listDiscoveredTracks("lmu")]);
  injectDiscoveredLMUIdentity(lmuCars, lmuTracks);
  for (const track of await listDiscoveredTracks("raceroom")) registerRaceRoomTrack(track.trackId, track.name);
  injectDiscoveredAMS2Identity(await listDiscoveredCars("ams2"), await listDiscoveredTracks("ams2"));

  const firstRun = IS_COMPILED && isFirstRun();
  const settings = loadSettings();
  if (IS_COMPILED && !IS_E2E) whatsNew.start(settings.onboardingComplete);
  setRecordingFrequencyHz(settings.recordingFrequencyHz);
  if (settings.wsRefreshRate) {
    wsManager.setRefreshRate(settings.wsRefreshRate);
  }
  setCacheMaxBytes(settings.cacheMaxMB * 1024 * 1024);

  // Empty-session cleanup runs after repair so pending candidates remain available.

  console.log("[Server] Starting RaceIQ Server...");
  // A native app may never kill another listener to claim a port.
  if (!desktop && httpPort !== 0) {
    clearHttpPort(httpPort);
    console.log("[Boot] Port cleared");
  }

  // Dynamic import is required here: dev-studio pulls @mastra/hono and the
  // DuckDB-backed Mastra instance, which must stay out of the production bundle.
  if (process.env.NODE_ENV !== "production") {
    const { mountStudioServer } = await import("./dev-studio");
    await mountStudioServer(app);
  }

  if (!dumpMode) await startSyncAndSplitJobs();
  if (featureFlags().leaderboard) expectOnlineWorker();
  const httpServer = startHttpServer({
    app,
    port: httpPort,
    staticDir,
    devPublicDir,
  });
  const boundHttpPort = httpServer.port;
  if (boundHttpPort === undefined) throw new Error("HTTP server did not bind a TCP port");
  if (httpPort === 0) await configureHttpAccess(auth, boundHttpPort);
  const httpAccess = getHttpAccess();
  for (const hostname of httpAccess.hosts.slice(1)) {
    startHttpServer({ app, port: boundHttpPort, staticDir, devPublicDir, access: { ...httpAccess, hostname } });
  }
  for (const host of httpAccess.hosts) {
    console.log(`[Server] HTTP/WS server listening on http://${host.includes(":") ? `[${host}]` : host}:${boundHttpPort}`);
  }

  if (recordingGameId === "fm-2023" || recordingGameId === "f1-2025" || recordingGameId === "lmu") {
    udpListener.setRecordingGameId(recordingGameId);
  }
  udpListener.setDumpOnly(dumpMode);

  let liveWorker: LiveWorkerHost | null = null;
  let nativeSources: NativeSourceSupervisor | null = null;
  let startupWorker: StartupWorkerHandle | null = null;
  let onlineWorker: { stop(): Promise<void> } | null = null;
  let classificationWorker: ClassificationMigrationWorkerHandle | null = null;
  let stopLiveEngineerVoicePackChecks: (() => void) | null = null;
  const stopEventLoopMonitor = startEventLoopMonitor();
  const requestShutdown = installShutdown({
    getNativeSources: () => nativeSources,
    getStartupWorker: () => startupWorker,
    getOnlineWorker: () => onlineWorker,
    stopClassificationMigrationWorker: () => classificationWorker?.stop(),
    stopWorkerPool: async () => {
      await Promise.all([driverCorners().stop(), workerPool.close()]);
    },
    stopLiveEngineerVoicePackChecks: () => {
      stopLiveEngineerVoicePackChecks?.();
      liveEngineerTtsEngine.stop();
      void radioWorker.shutDown();
      closeScreenStandings();
    },
    stopEventLoopMonitor,
    stopAssetPacks: () => assetPacks.stop(),
    clearDashboardPublicationNotifications: () => {
      setDashboardPublicationNotifier(null);
      wsManager.clearDashboardUpdateNotification();
    },
  });
  const notifyPublication = () => { wsManager.notifyDashboardUpdated(); wakeOnlineWorker(); };
  setDashboardPublicationNotifier(notifyPublication);
  if (desktop) setStdoutClosedHandler(() => requestShutdown("SIGTERM"));
  if (!dumpMode) {
    // Fence startup cleanup before telemetry listeners accept live sessions.
    const startupSessionIdHighWater = await getSessionIdHighWater();
    startupWorker = startStartupWorker(
      notifyPublication,
      (reprocessed) => { wsManager.broadcastNotification({ type: "lap-reprocessed", ...reprocessed }); },
      (event) => publishStrategyChanges([event]),
      () => wsManager.setStaleSessionsNotification(null),
      options.testDependencies?.workerPort,
      startupSessionIdHighWater,
    );
    stopLiveEngineerVoicePackChecks = liveEngineerVoicePack.startAutomaticChecks();
    subscribeSettingsSaved(() => void assetPacks.settingsChanged());
    assetPacks.start();
  }
  startMaintenanceTasks();

  const udpPort = options.udpPort ?? (Number(process.env.RACEIQ_DEV_UDP_PORT) || settings.udpPort || Number(process.env.UDP_PORT) || 5301);
  setDumpOnlyTelemetryRouting(dumpMode);
  startRadio(raceEngineerRadioEvents);
  if (usesLiveWorker(recordingGameId, dumpMode)) {
    liveWorker = new LiveWorkerHost({ radio: radioWorker });
    setLiveWorker(liveWorker);
    udpListener.useSource(liveWorker);
    liveWorker.launch();
  }
  let udpListening = false;
  try {
    // E2E launches uniquely named binaries; a wildcard bind would raise a firewall prompt for each one.
    await udpListener.start(udpPort, process.env.RACEIQ_E2E === "1" ? "127.0.0.1" : undefined);
    udpListening = true;
  } catch (error) {
    console.error(`[UDP] Unable to listen on port ${udpPort}; recording processing remains available:`, error);
  }

  try { if (featureFlags().leaderboard) onlineWorker = await startOnlineWorker(nativeBindingCandidateHost); }
  catch(cause) { console.error("[OnlineWorker] Unavailable; local recording remains active",cause instanceof OnlineTestPlatformError?cause.reason:"startup_failed"); }

  nativeSources = startNativeSourceSupervisor(recordingGameId, dumpMode, liveWorker);
  if (!dumpMode && loadSettings().iracingCaptureEnabled) await iracingCaptureManager.connect(true);
  classificationWorker = dumpMode ? null : startClassificationMigrationWorker({ resetInterrupted: true });
  const trayCandidates = httpAccess.hosts
    .map((host) => host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host)
    .map((host) => `http://${host.includes(":") ? `[${host}]` : host}:${boundHttpPort}`);
  const trayUrl = trayCandidates.find((url) => httpAccess.allowsOrigin(url, new Request(url)))
    ?? process.env.SERVER_ALLOWED_ORIGINS?.split(",").map((origin) => origin.trim()).find(Boolean)
    ?? trayCandidates[0];
  if (!desktop) startTray(trayUrl);

  if (firstRun && !desktop) {
    openFirstRunDashboard(boundHttpPort);
  }

  if (!dumpMode) startMaintenanceJobs();

  console.log(`[Server] RaceIQ Server is ready! (${memorySnapshot()})`);
  if (desktop) {
    // Unadorned machine-readable stdout, independent of diagnostic log formatting.
    writeStdout(`${JSON.stringify({ type: "raceiq-ready", protocolVersion: 1, url: `http://${desktop.hostname}:${boundHttpPort}`, udpPort, udpListening })}\n`);
    startDesktopUpdateChannel(() => {
      handleOverlayHostClosed();
      requestShutdown("SIGTERM");
    }, (message) => {
      if (!applyDesktopWindowHostMessage(message)) handleOverlayHostMessage(message);
    });
  }
  startOverlayHostChannel();
  process.send?.({ type: "shutdown-ready" });

  return { httpServer, httpPort: boundHttpPort, udpPort, dashboardUrl: trayUrl };
}

import { recoverSessionCaptureSplitJobs } from "@raceiq/backend-core/db/session-queries";
import { backfillTyreCompounds } from "@raceiq/backend-core/lap-analysis/tyre-compound-backfill";
import { startCommunityTunesSync } from "@raceiq/backend-core/tunes/community-sync";
import { reprocessStaleSessions, type ReprocessStaleDependencies } from "@raceiq/backend-core/session-capture/reprocess-stale";
import { countStaleRaceResults } from "@raceiq/db/session-result-queries";
import { RACE_RESULT_PROCESSOR_ID } from "@raceiq/backend-core/race-results/reconcile";
import { LAP_DETECTOR_ID } from "@raceiq/game-sdk/lap-detection/detector";
import { LAP_DETECTOR_ACC_ID } from "@raceiq/game-acc/lap-detector";
import { LAP_DETECTOR_AC_EVO_ID } from "@raceiq/game-ac-evo/lap-detector";
import { LAP_DETECTOR_IRACING_ID } from "@raceiq/game-iracing/lap-detector";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { startSessionCompressor } from "@raceiq/backend-core/session-capture/compressor";
import { startUpdateCheckSchedule } from "@raceiq/backend-core/runtime/update/check";
import { initializeStartupSplitMigration } from "../session-capture/split-migration";
import { startSessionCaptureSplitManager } from "../session-capture/split-manager";

export const ALL_DETECTOR_IDS = [
  LAP_DETECTOR_ID,
  LAP_DETECTOR_ACC_ID,
  LAP_DETECTOR_AC_EVO_ID,
  LAP_DETECTOR_IRACING_ID,
];

/**
 * The one ordered startup data-job queue. Each entry starts only after the previous one
 * finished. Entries marked "main" run on the main thread on behalf of the startup worker,
 * which owns the sequencing.
 */
export const STARTUP_QUEUE = [
  { id: "historical", runsOn: "worker" },
  { id: "stale-laps", runsOn: "main" },
  { id: "lmu-identity", runsOn: "worker" },
  { id: "race-results", runsOn: "worker" },
  { id: "stale-race-results", runsOn: "main" },
  { id: "tyre-compounds", runsOn: "main" },
] as const;

export type StartupQueueJobId = (typeof STARTUP_QUEUE)[number]["id"];
export type MainStartupJobId = Extract<(typeof STARTUP_QUEUE)[number], { runsOn: "main" }>["id"];

export interface StartupJobDependencies extends ReprocessStaleDependencies {
  startCommunityTunesSync?: () => void;
  countStaleRaceResults?: typeof countStaleRaceResults;
  backfillTyreCompounds?: typeof backfillTyreCompounds;
  recoverSessionCaptureSplitJobs?: typeof recoverSessionCaptureSplitJobs;
  initializeStartupSplitMigration?: typeof initializeStartupSplitMigration;
  startSessionCaptureSplitManager?: () => void;
}

export async function startSyncAndSplitJobs(dependencies: StartupJobDependencies = {}): Promise<void> {
  (dependencies.startCommunityTunesSync ?? startCommunityTunesSync)();
  try {
    // General Playwright fixtures retain raw captures; dedicated migration coverage omits this flag.
    if (process.env.PW_SKIP_STARTUP_SPLIT_MIGRATION !== "1") {
      await (dependencies.recoverSessionCaptureSplitJobs ?? recoverSessionCaptureSplitJobs)();
      await (dependencies.initializeStartupSplitMigration ?? initializeStartupSplitMigration)();
    }
    (dependencies.startSessionCaptureSplitManager ?? startSessionCaptureSplitManager)();
  } catch (error) {
    console.error("[CaptureSplit] Startup recovery failed:", error);
  }

}

/** Runs one main-thread queue entry; a failure is logged and never blocks later entries. */
export async function runMainStartupJob(job: MainStartupJobId, dependencies: StartupJobDependencies = {}): Promise<void> {
  try {
    if (job === "stale-laps") {
      await reprocessStaleSessions(ALL_DETECTOR_IDS, dependencies);
    } else if (job === "stale-race-results") {
      const count = await (dependencies.countStaleRaceResults ?? countStaleRaceResults)(RACE_RESULT_PROCESSOR_ID);
      if (count > 0) {
        console.log(`[Server] ${count} session result(s) use an older processor — will prompt user to recalculate`);
        if (process.env.RACEIQ_E2E !== "1") {
          wsManager.setStaleRaceResultsNotification({
            type: "stale-race-results",
            sessionCount: count,
            currentVersion: RACE_RESULT_PROCESSOR_ID,
          });
        }
      }
    } else {
      await (dependencies.backfillTyreCompounds ?? backfillTyreCompounds)();
    }
  } catch (error) {
    console.error(`[Server] Startup job ${job} failed:`, error);
  }
}

export function startMaintenanceJobs(): void {
  startSessionCompressor();
  startUpdateCheckSchedule();
}

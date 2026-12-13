import { recoverSessionCaptureSplitJobs } from "@raceiq/backend-core/db/session-queries";
import { runFrameBackfill } from "@raceiq/backend-core/tracks/frame-backfill";
import { startCommunityTunesSync } from "@raceiq/backend-core/tunes/community-sync";
import { LAP_DETECTOR_ID } from "@raceiq/game-sdk/lap-detection/detector";
import { LAP_DETECTOR_ACC_ID } from "@raceiq/game-acc/lap-detector";
import { LAP_DETECTOR_AC_EVO_ID } from "@raceiq/game-ac-evo/lap-detector";
import { LAP_DETECTOR_IRACING_ID } from "@raceiq/game-iracing/lap-detector";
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

/** The ordered startup data-job queue. Each entry starts only after the previous one finished. */
export const STARTUP_QUEUE = [
  { id: "replay-stale" },
] as const;

export type StartupQueueJobId = (typeof STARTUP_QUEUE)[number]["id"];

interface StartupJobDependencies {
  runFrameBackfill?: typeof runFrameBackfill;
  startCommunityTunesSync?: () => void;
  recoverSessionCaptureSplitJobs?: typeof recoverSessionCaptureSplitJobs;
  initializeStartupSplitMigration?: typeof initializeStartupSplitMigration;
  startSessionCaptureSplitManager?: () => void;
}

export async function startSyncAndSplitJobs(dependencies: StartupJobDependencies = {}): Promise<void> {
  await (dependencies.runFrameBackfill ?? runFrameBackfill)();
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

export function startMaintenanceJobs(): void {
  startSessionCompressor();
  startUpdateCheckSchedule();
}

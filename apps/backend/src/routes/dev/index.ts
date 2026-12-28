import { Hono } from "hono";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../games/init";
import { importRoutes } from "./import-routes";
import { recordingPacketRoutes, recordingRoutes } from "./recording-routes";
import { replayRoutes } from "./replay-routes";
import { liveEngineerDevRoutes, liveEngineerReplayRoutes } from "../../runtime/live-engineer";
// Initialize game adapters on module load, exactly once for the dev route tree.
initGameAdapters(featureFlags().gt7);
initServerGameAdapters(featureFlags().gt7);

// Keep registration order identical to the former monolithic router.
export const devRoutes = new Hono()
  .route("/", recordingRoutes)
  .route("/", importRoutes)
  .route("/", replayRoutes)
  .route("/", recordingPacketRoutes)
  .route("/", liveEngineerDevRoutes)
  .route("/", liveEngineerReplayRoutes);

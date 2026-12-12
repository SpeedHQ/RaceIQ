import { parentPort } from "node:worker_threads";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { detectCorners } from "@raceiq/backend-core/lap-analysis/corners";
import { telemetryToSymptoms } from "@raceiq/backend-core/ai/tune-symptoms";
import { symptomsToIssues } from "@raceiq/backend-core/ai/tune-issues";

initGameAdapters();

parentPort!.on("message", (packets: TelemetryPacket[]) => {
  try {
    const corners = detectCorners(packets);
    const issues = symptomsToIssues(telemetryToSymptoms(packets, corners));
    parentPort!.postMessage({ issues });
  } catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});

import { pauseOpenRunOnStartup, setExperimentRunComparator, startExperimentRunSync } from "@raceiq/backend-core/experiments/run-service";
import { backfillSetupCopies } from "@raceiq/db/experiment-version-queries";
import { MIN_LAPS_PER_ARM } from "@raceiq/experiments/comparison/compare";
import { registerProcessDisposer } from "@raceiq/backend-core/runtime/process-disposers";
import { loadArmComparison } from "../experiments/comparison/load";

export function registerExperimentRunComparator(): void {
  setExperimentRunComparator(async (experimentId, comparedVersionId, versionId) => {
    const { a, b, deltaMean, significance, favours } = await loadArmComparison(experimentId, comparedVersionId, versionId, "lapTimeSec");
    if (a.n < MIN_LAPS_PER_ARM || b.n < MIN_LAPS_PER_ARM) return { verdict: "not-enough-data", deltaSec: deltaMean };
    const verdict = significance !== "significant" ? "no-difference" : favours === "b" ? "faster" : "slower";
    return { verdict, deltaSec: deltaMean };
  });
}

/** Run after the database is ready and before any telemetry arrives. */
export async function initExperimentRuns(): Promise<void> {
  registerExperimentRunComparator();
  await backfillSetupCopies();
  await pauseOpenRunOnStartup();
  registerProcessDisposer(startExperimentRunSync());
}

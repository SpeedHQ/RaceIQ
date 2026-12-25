import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { ExperimentPanel } from "../ExperimentPanel";

export function ExperimentWidget({ run, interactive }: { run: ExperimentRunView; interactive: boolean }) {
  return <ExperimentPanel run={run} variant="widget" interactive={interactive} />;
}

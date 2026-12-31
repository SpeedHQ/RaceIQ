import type { VersionKind } from "@raceiq/shared/racing/experiments/focus";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

export interface ReviewVersion {
  version: number;
  label: string;
}

export interface ReviewExperiment extends ReviewVersion {
  kind: VersionKind;
  experimentId: number;
  appliedChanges: string | null;
  driverComment?: string | null;
  notes?: string | null;
}

/** The version the reviewed one was made from. */
export interface ReviewBaseline extends ReviewVersion {
  laps: LapMeta[];
  summary: ExperimentVersionSummary | undefined;
  /** Undefined until the server compared both versions. */
  significance: "significant" | "not-significant" | "inconclusive" | undefined;
}

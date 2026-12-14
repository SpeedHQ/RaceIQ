/** Why a cached AI report no longer matches its lap. Kept with the report instead of deleting it. */
export type AnalysisStaleReason = "lap-redetected";

/** Server progress while sessions are re-detected with the current lap detector. */
export type LapReprocessProgressNotification = {
  type: "lap-reprocess-progress";
  done: number;
  total: number;
  failed: number;
};

export function isLapReprocessProgressNotification(value: unknown): value is LapReprocessProgressNotification {
  return typeof value === "object" && value !== null && "type" in value && value.type === "lap-reprocess-progress"
    && "done" in value && typeof value.done === "number"
    && "total" in value && typeof value.total === "number"
    && "failed" in value && typeof value.failed === "number";
}

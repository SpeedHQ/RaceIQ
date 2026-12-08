import { m } from "@/paraglide/messages";
import { invalidateDashboardQueries } from "@/hooks/dashboard";
import { queryKeys } from "@/hooks/query-keys";
import { queryClient } from "@/lib/queryClient";
import { authenticatedFetch } from "@/lib/rpc";
import { telemetryStore } from "../stores/telemetry";

/**
 * Recalculate stale race results. The POST resolves only after every session was processed,
 * so it is authoritative even if a WebSocket progress message was missed.
 */
export async function reconcileStaleRaceResults(
  sessionCount: number,
  fetcher: (path: string, init: RequestInit) => Promise<Response> = authenticatedFetch,
): Promise<void> {
  const actions = telemetryStore.actions;
  actions.setRaceResultReprocessError(null);
  actions.setRaceResultReprocessProgress({ done: 0, total: sessionCount });
  try {
    const response = await fetcher("/api/race-results/reconcile-stale", { method: "POST" });
    if (!response.ok) throw new Error(`Server returned ${response.status}`);
    const body = (await response.json()) as { results?: { status: string }[] };
    const failed = (body.results ?? []).some((result) => result.status === "error");
    actions.setRaceResultReprocessProgress(null);
    if (failed) actions.setRaceResultReprocessError(m.diag_race_results_error());
    else actions.setStaleRaceResults(null);
    invalidateDashboardQueries();
    for (const queryKey of [queryKeys.sessions, queryKeys.sessionResults, queryKeys.raceResultSummaries, queryKeys.raceResultRecents]) {
      queryClient.invalidateQueries({ queryKey });
    }
  } catch (caught) {
    actions.setRaceResultReprocessProgress(null);
    actions.setRaceResultReprocessError(caught instanceof Error ? caught.message : m.diag_race_results_error());
  }
}

import type { GameId } from "@raceiq/shared/games/ids";
import { parseStoredDriverProfileSummary } from "@raceiq/shared/integrations/ai/driver-profile-summary";
import { useDriverProfileRuns, useRunDriverProfile } from "../../hooks/driver-profile";
import type { DriverStoredSummary } from "./AiSummaryCard";

function latestSummary(runs: { status: string; plan: string | null; createdAt: string }[]): { plan: DriverStoredSummary | null; grounded: boolean; planDate: string | null } {
  for (const run of runs) {
    if (run.status !== "succeeded" || !run.plan) continue;
    const parsed = parseStoredDriverProfileSummary(run.plan);
    if (parsed.success) return { plan: parsed.data, grounded: parsed.grounded, planDate: run.createdAt };
  }
  return { plan: null, grounded: false, planDate: null };
}

function runStatus(latest: { status: string; error: string | null } | null | undefined, mutation: { isPending: boolean; error: Error | null }) {
  return {
    runPending: mutation.isPending || latest?.status === "queued" || latest?.status === "running",
    runError: mutation.error?.message ?? latest?.error ?? null,
  };
}

export function useDriverProfileAi(gameId: GameId, hasPaceLaps: boolean) {
  const runsQuery = useDriverProfileRuns({ gameId });
  const runMutation = useRunDriverProfile();
  const runs = runsQuery.data?.runs ?? [];
  const { runPending, runError } = runStatus(runsQuery.data?.latest, runMutation);
  const runState = runsQuery.data?.state;

  return {
    runs,
    ai: {
      ...latestSummary(runs),
      state: runState,
      reason: runsQuery.data?.reason,
      runError,
      loadFailed: runsQuery.isError,
      onRetry: () => void runsQuery.refetch(),
      refreshing: runPending,
      canRefresh: Boolean(hasPaceLaps && runsQuery.data?.configured && !runPending),
      onRefresh: () => runMutation.mutate({ gameId, retry: runState === "failed" }),
    },
  };
}

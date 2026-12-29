import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DriverCornerAnalysis, DriverCornerBuildStatus } from "@raceiq/shared/racing/driver-profile/corners";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { CornerRepeatabilityState } from "../components/driver/corner-repeatability";
import { client } from "../lib/rpc";

type AnalysisAnswer = { outcome: "ready"; analysis: DriverCornerAnalysis } | { outcome: "unavailable" };
type StartAnswer = { outcome: "started"; status: DriverCornerBuildStatus } | { outcome: "recording" | "unavailable" };

/** Both queries wait until Details is open; a build keeps running on the server when it closes. */
export function useDriverCorners(gameId: GameId, enabled: boolean): CornerRepeatabilityState {
  const qc = useQueryClient();
  const analysisKey = [...queryKeys.driverProfile(gameId), "corners"];
  const statusKey = [...analysisKey, "build"];
  const headers = { "X-Game-Id": gameId };

  const status = useQuery({
    queryKey: statusKey,
    queryFn: async () => {
      const before = qc.getQueryData<DriverCornerBuildStatus>(statusKey);
      const now = await rpcJson<DriverCornerBuildStatus>(await client.api.drivers.profile.corners.build.$get({}, { headers }));
      const stopped = before?.state === "building" && now.state !== "building";
      if (before && (stopped || now.builtSessions > before.builtSessions)) void qc.invalidateQueries({ queryKey: analysisKey, exact: true });
      return now;
    },
    enabled,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.state === "building" ? 2_000 : false),
  });

  const analysis = useQuery({
    queryKey: analysisKey,
    queryFn: async (): Promise<AnalysisAnswer> => {
      const res = await client.api.drivers.profile.corners.$get({}, { headers });
      if (res.status === 503) return { outcome: "unavailable" };
      return { outcome: "ready", analysis: await rpcJson<DriverCornerAnalysis>(res) };
    },
    enabled,
    staleTime: 0,
  });

  const start = useMutation({
    mutationFn: async (): Promise<StartAnswer> => {
      const res = await client.api.drivers.profile.corners.build.$post({ json: { mode: "missing" } }, { headers });
      if (res.status === 409) return { outcome: "recording" };
      if (res.status === 503) return { outcome: "unavailable" };
      return { outcome: "started", status: await rpcJson<DriverCornerBuildStatus>(res) };
    },
    onSuccess: async (answer) => {
      if (answer.outcome !== "started") return;
      await qc.cancelQueries({ queryKey: statusKey });
      qc.setQueryData(statusKey, answer.status);
    },
  });

  return {
    status: status.data ?? null,
    analysis: analysis.data?.outcome === "ready" ? analysis.data.analysis : null,
    unavailable: analysis.data?.outcome === "unavailable" || start.data?.outcome === "unavailable",
    recording: start.data?.outcome === "recording",
    starting: start.isPending,
    loadFailed: status.isError || analysis.isError || start.isError,
    onStart: () => start.mutate(),
    onRetry: () => {
      start.reset();
      void status.refetch();
      void analysis.refetch();
    },
  };
}

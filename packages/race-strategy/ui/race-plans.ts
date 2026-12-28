import { z } from "zod";
import { ActiveRacePlansResponseSchema, ActiveRacePlanResponseSchema, RacePlanRecalculationResponseSchema, RacePlanSchema, RacePlanSummariesResponseSchema, SessionRaceStrategyResponseSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { PaceEvidenceSchema, RankedPlanSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlanGeneration, RacePlanInput, SetActiveRacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { raceStrategyApi } from "./rpc";
import { liveStrategyKeys } from "./live-strategy-queries";
import { RaceStrategySnapshotSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";

export const OptimizeRacePlansResponseSchema = z.object({
  plans: z.array(RankedPlanSchema).max(4),
  forecastSource: z.enum(["game", "none"]),
}).strict();

export const racePlanKeys = {
  prefix: ["race-plans"] as const,
  all: (gameId: GameId | null) => ["race-plans", gameId] as const,
  summaries: (gameId: GameId | null) => ["race-plans", gameId, "summaries"] as const,
  plan: (id: string) => ["race-plans", "plan", id] as const,
  active: ["race-plans", "active"] as const,
  session: (gameId: GameId | null, sessionId: number | null) => ["race-plans", "session", gameId, sessionId] as const,
  paceEvidence: (gameId: GameId, carId: string, trackId: string, pi: number | null) => ["race-plans", gameId, "pace-evidence", carId, trackId, pi] as const,
};

export function usePaceEvidence(gameId: GameId, carId: string, trackId: string, pi: number | null) {
  return useQuery({
    queryKey: racePlanKeys.paceEvidence(gameId, carId, trackId, pi),
    enabled: !!(gameId && carId && trackId),
    queryFn: async () => PaceEvidenceSchema.parse(await raceStrategyApi.getPaceEvidence(gameId, { carId, trackId, pi })),
    refetchInterval: (query) => query.state.data?.backfill.pending ? 2000 : false,
  });
}

export function useRacePlanSummaries(gameId: GameId | null) {
  return useQuery({
    queryKey: racePlanKeys.summaries(gameId),
    enabled: gameId != null,
    queryFn: async ({ signal }) => RacePlanSummariesResponseSchema.parse(await raceStrategyApi.listPlanSummaries(gameId!, signal)),
  });
}

export function useFetchRacePlan() {
  const queryClient = useQueryClient();
  return (id: string) => queryClient.fetchQuery({
    queryKey: racePlanKeys.plan(id),
    staleTime: 0,
    queryFn: async ({ signal }) => RacePlanSchema.parse(await raceStrategyApi.getPlan(id, signal)),
  });
}

export function useActiveRacePlans(enabled = true) {
  return useQuery({
    queryKey: racePlanKeys.active,
    enabled,
    queryFn: async ({ signal }) => ActiveRacePlansResponseSchema.parse(await raceStrategyApi.activePlans(signal)),
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
}

export function useSessionRaceStrategy(gameId: GameId | null, sessionId: number | null) {
  return useQuery({
    queryKey: racePlanKeys.session(gameId, sessionId),
    enabled: gameId != null && sessionId != null,
    refetchOnMount: "always",
    queryFn: async () => SessionRaceStrategyResponseSchema.parse(await raceStrategyApi.sessionStrategy(gameId!, sessionId!)),
  });
}

export function useSaveRacePlan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id?: string; input: RacePlanInput }) => {
      return RacePlanSchema.parse(await raceStrategyApi.savePlan(input, id));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix });
    },
  });
}

export function useDeleteRacePlan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => z.object({ deleted: z.literal(true) }).parse(await raceStrategyApi.deletePlan(id)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix });
    },
  });
}

export function useSetActiveRacePlan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: SetActiveRacePlanInput) => ActiveRacePlanResponseSchema.parse(await raceStrategyApi.setActivePlan(input)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix });
    },
  });
}

export function useRecalculateRacePlan() {
  return useMutation({
    mutationFn: async ({ id, generation }: { id: string; generation: RacePlanGeneration }) =>
      RacePlanRecalculationResponseSchema.parse(await raceStrategyApi.recalculatePlan(id, generation)),
  });
}

export class KeepRacePlanError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Keeping the race plan failed with status ${status}`);
    this.status = status;
  }
}

export function useKeepRacePlan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id }: { id: string; gameId: GameId; sessionId: number }) => {
      const result = await raceStrategyApi.keepRacePlan(id, { activate: true });
      if (!result.ok) throw new KeepRacePlanError(result.status);
      return RacePlanSchema.parse(result.data);
    },
    onSettled: async (_plan, _error, { gameId, sessionId }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix }),
        queryClient.invalidateQueries({ queryKey: liveStrategyKeys.prefix }),
      ]);
      try {
        telemetryStore.actions.setRaceStrategySnapshot(RaceStrategySnapshotSchema.parse(await raceStrategyApi.strategySnapshot(gameId, sessionId)));
      } catch { /* the next pushed snapshot corrects the card */ }
    },
  });
}

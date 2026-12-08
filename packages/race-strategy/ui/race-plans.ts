import { z } from "zod";
import { ActiveRacePlansResponseSchema, ActiveRacePlanResponseSchema, RacePlanRecalculationResponseSchema, RacePlanSchema, RacePlanSummariesResponseSchema, RacePlansResponseSchema } from "@raceiq/shared/racing/live/race-plan";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlanGeneration, RacePlanInput, SetActiveRacePlanInput } from "@raceiq/shared/racing/live/race-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRaceStrategyHost } from "./host";

export const racePlanKeys = {
  prefix: ["race-plans"] as const,
  all: (gameId: GameId | null) => ["race-plans", gameId] as const,
  summaries: (gameId: GameId | null) => ["race-plans", gameId, "summaries"] as const,
  plan: (id: string) => ["race-plans", "plan", id] as const,
  active: ["race-plans", "active"] as const,
};

export function useRacePlans(gameId: GameId | null) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: racePlanKeys.all(gameId),
    enabled: gameId != null,
    queryFn: async ({ signal }) => RacePlansResponseSchema.parse(await api.listPlans(gameId!, signal)),
  });
}

export function useRacePlanSummaries(gameId: GameId | null) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: racePlanKeys.summaries(gameId),
    enabled: gameId != null,
    queryFn: async ({ signal }) => RacePlanSummariesResponseSchema.parse(await api.listPlanSummaries(gameId!, signal)),
  });
}

export function useFetchRacePlan() {
  const { api } = useRaceStrategyHost();
  const queryClient = useQueryClient();
  return (id: string) => queryClient.fetchQuery({
    queryKey: racePlanKeys.plan(id),
    staleTime: 0,
    queryFn: async ({ signal }) => RacePlanSchema.parse(await api.getPlan(id, signal)),
  });
}

export function useRacePlan(id: string | null) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: racePlanKeys.plan(id ?? ""),
    enabled: id != null,
    queryFn: async ({ signal }) => RacePlanSchema.parse(await api.getPlan(id!, signal)),
  });
}

export function useActiveRacePlans() {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: racePlanKeys.active,
    queryFn: async ({ signal }) => ActiveRacePlansResponseSchema.parse(await api.activePlans(signal)),
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
}

export function useSaveRacePlan(_gameId: GameId | null) {
  const { api } = useRaceStrategyHost();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id?: string; input: RacePlanInput }) => {
      return RacePlanSchema.parse(await api.savePlan(input, id));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix });
    },
  });
}

export function useDeleteRacePlan(_gameId: GameId | null) {
  const { api } = useRaceStrategyHost();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => z.object({ deleted: z.literal(true) }).parse(await api.deletePlan(id)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix });
    },
  });
}

export function useSetActiveRacePlan() {
  const { api } = useRaceStrategyHost();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: SetActiveRacePlanInput) => ActiveRacePlanResponseSchema.parse(await api.setActivePlan(input)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix });
    },
  });
}

export function useRecalculateRacePlan() {
  const { api } = useRaceStrategyHost();
  return useMutation({
    mutationFn: async ({ id, generation }: { id: string; generation: RacePlanGeneration }) =>
      RacePlanRecalculationResponseSchema.parse(await api.recalculatePlan(id, generation)),
  });
}

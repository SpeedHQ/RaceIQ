import { z } from "zod";
import { ActiveRacePlansResponseSchema, ActiveRacePlanResponseSchema, RacePlanRecalculationResponseSchema, RacePlanSchema, RacePlanStintInputSchema, RacePlanSummariesResponseSchema, RacePlansResponseSchema, SessionRaceStrategyResponseSchema } from "@raceiq/race-strategy-core/contracts/race-plan";
import { PlanProjectionSchema, WetnessBucketSchema, type PaceEvidence, type RankedPlan } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlanGeneration, RacePlanInput, SetActiveRacePlanInput } from "@raceiq/race-strategy-core/contracts/race-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRaceStrategyHost } from "./host";
import { liveStrategyKeys } from "./live-strategy-queries";
import { RaceStrategySnapshotSchema } from "@raceiq/race-strategy-core/contracts/race-time-strategy";

export const PaceCellSchema = z.object({
  compound: z.string().nullable(),
  wetness: WetnessBucketSchema,
  baseLapSeconds: z.number().finite(),
  wearSlope: z.number().finite().nullable(),
  fuelSlope: z.number().finite().nullable(),
  laps: z.number().int().nonnegative(),
  validLaps: z.number().int().nonnegative(),
  standardError: z.number().finite().nonnegative(),
  confidence: z.enum(["measured", "low"]),
}).strict();

export const PitTimeModelSchema = z.object({
  inLapLossSeconds: z.number().finite(),
  outLapLossSeconds: z.number().finite(),
  laneLossSeconds: z.number().finite(),
  serviceBaseSeconds: z.number().finite(),
  fuelSecondsPerUnit: z.number().finite(),
  tyreChangeSeconds: z.number().finite(),
  energySecondsPerFraction: z.number().finite(),
  serviceComposition: z.enum(["sum", "max"]),
  standardError: z.number().finite(),
  stops: z.number().int().nonnegative(),
  source: z.enum(["measured", "settings"]),
}).strict();

export const PaceEvidenceSchema = z.object({
  cells: z.array(PaceCellSchema).max(400),
  pitTime: PitTimeModelSchema,
  asOf: z.string(),
  backfill: z.object({ pending: z.number().int().nonnegative(), done: z.boolean() }).strict(),
}).strict() satisfies z.ZodType<PaceEvidence>;

export const RankedPlanSchema = z.object({
  stints: z.array(RacePlanStintInputSchema).min(1).max(100),
  conditionsSource: z.array(z.enum(["forecast", "driver", "default"])),
  projection: PlanProjectionSchema,
  deltaSeconds: z.number().finite(),
  label: z.string(),
  tags: z.array(z.enum(["recommended", "fastest", "fewest-stops"])),
  stopWindows: z.array(z.object({ earliest: z.number().int(), ideal: z.number().int(), latest: z.number().int() }).strict()),
  repairAtStop: z.array(z.boolean()),
}).strict().superRefine((plan, context) => {
  if (plan.conditionsSource.length !== plan.stints.length) {
    context.addIssue({ code: "custom", message: "conditionsSource must match stints", path: ["conditionsSource"] });
  }
}) satisfies z.ZodType<RankedPlan>;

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
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: racePlanKeys.paceEvidence(gameId, carId, trackId, pi),
    enabled: !!(gameId && carId && trackId),
    queryFn: async () => PaceEvidenceSchema.parse(await api.getPaceEvidence(gameId, { carId, trackId, pi })),
    refetchInterval: (query) => query.state.data?.backfill.pending ? 2000 : false,
  });
}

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

export function useActiveRacePlans(enabled = true) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: racePlanKeys.active,
    enabled,
    queryFn: async ({ signal }) => ActiveRacePlansResponseSchema.parse(await api.activePlans(signal)),
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
}

export function useSessionRaceStrategy(gameId: GameId | null, sessionId: number | null) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: racePlanKeys.session(gameId, sessionId),
    enabled: gameId != null && sessionId != null,
    refetchOnMount: "always",
    queryFn: async () => SessionRaceStrategyResponseSchema.parse(await api.sessionStrategy(gameId!, sessionId!)),
  });
}

export function useSaveRacePlan() {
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

export function useDeleteRacePlan() {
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

export class KeepRacePlanError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Keeping the race plan failed with status ${status}`);
    this.status = status;
  }
}

export function useKeepRacePlan() {
  const { api, applyRaceStrategySnapshot } = useRaceStrategyHost();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id }: { id: string; gameId: GameId; sessionId: number }) => {
      const result = await api.keepRacePlan(id, { activate: true });
      if (!result.ok) throw new KeepRacePlanError(result.status);
      return RacePlanSchema.parse(result.data);
    },
    onSettled: async (_plan, _error, { gameId, sessionId }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix }),
        queryClient.invalidateQueries({ queryKey: liveStrategyKeys.prefix }),
      ]);
      try {
        applyRaceStrategySnapshot?.(RaceStrategySnapshotSchema.parse(await api.strategySnapshot(gameId, sessionId)));
      } catch { /* the next pushed snapshot corrects the card */ }
    },
  });
}

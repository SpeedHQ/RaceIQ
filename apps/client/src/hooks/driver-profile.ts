import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DriverProfileSummary } from "@raceiq/shared/integrations/ai/driver-profile-summary";
import type { DriverFingerprint } from "@raceiq/backend/driver-profile/fingerprint";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";
import { client } from "../lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";

export interface DriverProfileResponse {
  fingerprint: DriverFingerprint;
  gameName: string;
}
export type DriverProfileRunStatus = "queued" | "running" | "succeeded" | "failed";
export type DriverProfileState = DriverProfileRunStatus | "disabled" | "not-configured";

export interface DriverProfileRun {
  id: number;
  scopeKey: string;
  gameId: GameId;
  carId: string | null;
  trackId: string | null;
  poolKey: string;
  status: DriverProfileRunStatus;
  fingerprint: string | null;
  plan: string | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  model: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface DriverProfileRunsResponse {
  scope: { gameId: GameId };
  gameName: string;
  state: DriverProfileState;
  enabled: boolean;
  configured: boolean;
  reason?: string;
  latest: DriverProfileRun | null;
  runs: DriverProfileRun[];
}

export interface DriverProfileRunMutationResponse {
  scope: DriverProfileRunsResponse["scope"];
  gameName: string;
  state: DriverProfileState;
  run: DriverProfileRun | null;
  summary?: DriverProfileSummary;
  fingerprint?: DriverFingerprint;
  usage?: { inputTokens: number; outputTokens: number; costUsd: number; durationMs: number; model: string };
  error?: string;
}

export interface DriverProfileRunScope {
  gameId?: GameId | null;
}

export function useDriverProfileRuns(scope?: DriverProfileRunScope) {
  const storeGameId = useGameId();
  const gameId = scope?.gameId ?? storeGameId;
  return useQuery({
    queryKey: queryKeys.driverProfileRuns(gameId),
    queryFn: async () => {
      if (!gameId) throw new Error("Missing game context");
      const res = await client.api.drivers.profile.runs.$get({ query: { limit: "50" } }, { headers: { "X-Game-Id": gameId } });
      return rpcJson<DriverProfileRunsResponse>(res);
    },
    enabled: !!gameId,
    refetchInterval: (query) => {
      const status = query.state.data?.latest?.status;
      return status === "queued" || status === "running" ? 2_000 : false;
    },
  });
}

export function useRunDriverProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ gameId, retry = false }: { gameId: GameId; retry?: boolean }) => {
      const res = await client.api.drivers.profile.runs.$post({ query: { runNow: retry ? undefined : "true", retry: retry ? "true" : undefined } }, { headers: { "X-Game-Id": gameId } });
      return rpcJson<DriverProfileRunMutationResponse>(res);
    },
    onSettled: (_data, _error, variables) => {
      void qc.invalidateQueries({ queryKey: queryKeys.driverProfileRuns(variables.gameId) });
      void qc.invalidateQueries({ queryKey: queryKeys.driverProfile(variables.gameId) });
    },
  });
}

export function useDriverProfile(scope?: { gameId?: GameId | null; enabled?: boolean }) {
  const storeGameId = useGameId();
  const gameId = scope?.gameId ?? storeGameId;
  return useQuery({
    queryKey: queryKeys.driverProfile(gameId),
    queryFn: async () => {
      if (!gameId) throw new Error("Missing game context");
      const res = await client.api.drivers.profile.$get({ query: {} }, { headers: { "X-Game-Id": gameId } });
      return rpcJson<DriverProfileResponse>(res);
    },
    enabled: !!gameId && (scope?.enabled ?? true),
  });
}

export function useDriverProfileOverview(scope?: { gameId?: GameId | null }) {
  const storeGameId = useGameId();
  const gameId = scope?.gameId ?? storeGameId;
  return useQuery({
    // Nested under the profile key so every profile invalidation also refreshes the overview.
    queryKey: [...queryKeys.driverProfile(gameId), "overview"],
    queryFn: async () => {
      if (!gameId) throw new Error("Missing game context");
      const res = await client.api.drivers.profile.overview.$get({}, { headers: { "X-Game-Id": gameId } });
      return rpcJson<DriverProfileOverview>(res);
    },
    enabled: !!gameId,
    refetchInterval: (query) => ((query.state.data?.career.pendingSessions ?? 0) > 0 ? 10_000 : false),
  });
}

export function useDriverProfileBackfill(gameId: GameId) {
  const qc = useQueryClient();
  const [processed, setProcessed] = useState(0);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const mutation = useMutation({
    mutationFn: async ({ since }: { since: string }) => {
      const controller = new AbortController();
      abort.current = controller;
      setProcessed(0);
      let afterLapId: number | undefined;
      let failedLaps = 0;
      while (!controller.signal.aborted) {
        const res = await client.api["lap-insights"].backfill.$post({ json: { gameId, since, afterLapId, limit: 25 } }, { init: { signal: controller.signal } });
        const page = await rpcJson<{ processed: number; errors: number; nextAfterLapId: number | null }>(res);
        setProcessed((count) => count + page.processed);
        failedLaps += page.errors;
        if (page.nextAfterLapId === null) {
          if (failedLaps > 0) throw new Error(`${failedLaps} laps could not be analysed`);
          return;
        }
        if (afterLapId !== undefined && page.nextAfterLapId <= afterLapId) throw new Error("Lap analysis cursor did not advance");
        afterLapId = page.nextAfterLapId;
      }
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.driverProfile(gameId) }),
  });
  return { ...mutation, processed };
}

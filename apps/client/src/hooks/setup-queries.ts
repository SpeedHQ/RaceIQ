import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "../lib/rpc";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import type { SetupContentSection } from "@raceiq/shared/racing/setups/content";
import type { CopySetupInput, PlacedSetup, PlaceSetupError, PlaceTuneInput, SetupCandidate, StartSetupFiles } from "@raceiq/setups/contracts";

export function useSetupFiles(gameId: "acc" | "ac-evo" | null) {
  return useQuery({
    queryKey: ["setup-files", gameId],
    queryFn: async () => {
      const res = await (client.api.tunes as any)["setup-files"].$get({ query: { gameId } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return (await res.json()) as StartSetupFiles & {
        tracks?: string[];
        trackNames?: Record<string, string>;
        trackAliases?: Record<string, string[]>;
        error?: string;
      };
    },
    enabled: gameId != null,
    staleTime: 30_000,
  });
}

export function useSetupFileContent(gameId: "acc" | "ac-evo" | null, path: string | null) {
  return useQuery({
    queryKey: ["setup-file-content", gameId, path],
    queryFn: async () => {
      const res = await (client.api.tunes as any)["setup-file-content"].$get({ query: { gameId, path } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return res.json() as Promise<{
        fileName: string;
        kind: "json" | "carsetup";
        presetId: string | null;
        formatted: string | null;
        sections: SetupContentSection[] | null;
        setup: Record<string, unknown> | null;
        error?: string;
      }>;
    },
    enabled: gameId != null && path != null,
    staleTime: 30_000,
  });
}

export function useInspectCarSetup() {
  return useMutation({
    mutationFn: async (contentBase64: string) => {
      const res = await client.api.tunes["inspect-carsetup"].$post({ json: { contentBase64 } });
      if (!res.ok) throw await errorFromResponse(res);
      return (await res.json()) as {
        presetId: string | null; carModel: string | null; carName: string | null; knownCar: boolean;
        sections: SetupContentSection[]; knobs: Record<string, number>;
      };
    },
  });
}

export function usePlaceSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: { gameId: "acc" | "ac-evo"; carName: string; trackName: string; fileName: string; content?: unknown; contentBase64?: string }) => {
      const res = await (client.api.tunes as any)["place-setup"].$post({ json: data });
      if (!res.ok) throw await errorFromResponse(res);
      return (await res.json()) as { absolutePath: string; carModel: string; trackName: string; fileName: string; placed: boolean };
    },
    onSuccess: (_r, vars) => qc.invalidateQueries({ queryKey: ["setup-files", vars.gameId] }),
  });
}

export function useImportTuneFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: { gameId: "acc" | "ac-evo"; filePath?: string; fileName?: string; contentBase64?: string; name?: string; author?: string; carId: string; category?: string }) => {
      const res = await client.api.tunes["import-file"].$post({ json: data });
      if (!res.ok) throw await errorFromResponse(res);
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.userTunes }),
  });
}

const SETUP_CANDIDATE_POLL_MS = 2000;

export function useSetupCandidates(experimentId: number) {
  return useQuery({
    queryKey: ["experiment-setup-candidates", experimentId],
    queryFn: async () => {
      const res = await client.api.experiments[":id"]["setup-candidates"].$get({ param: { id: String(experimentId) } });
      if (!res.ok) throw await errorFromResponse(res);
      return ((await res.json()) as { candidates: SetupCandidate[] }).candidates;
    },
    refetchInterval: SETUP_CANDIDATE_POLL_MS,
  });
}

async function placeError(res: Pick<Response, "status" | "statusText" | "text">): Promise<PlaceSetupError> {
  const body = await res.text();
  const error: PlaceSetupError = await errorFromResponse({ status: res.status, statusText: res.statusText, text: async () => body });
  if (error.code === "edits-not-exportable") error.fields = (JSON.parse(body) as { fields?: string[] }).fields;
  return error;
}

export function usePlaceTune() {
  const qc = useQueryClient();
  return useMutation<PlacedSetup, PlaceSetupError, PlaceTuneInput>({
    mutationFn: async ({ tuneId, trackFolder, useOriginal }) => {
      const res = await client.api.tunes[":id"].place.$post({ param: { id: String(tuneId) }, json: { trackFolder, useOriginal } });
      if (!res.ok) throw await placeError(res);
      return (await res.json()) as PlacedSetup;
    },
    onSuccess: (_r, vars) =>
      Promise.all([qc.invalidateQueries({ queryKey: ["setup-files", vars.gameId] }), qc.invalidateQueries({ queryKey: queryKeys.userTunes })]),
  });
}

export function useCopySetup() {
  const qc = useQueryClient();
  return useMutation<PlacedSetup, PlaceSetupError, CopySetupInput>({
    mutationFn: async (data) => {
      const res = await client.api.tunes["place-setup"].$post({ json: data });
      if (!res.ok) throw await placeError(res);
      return (await res.json()) as PlacedSetup;
    },
    onSuccess: (_r, vars) => qc.invalidateQueries({ queryKey: ["setup-files", vars.gameId] }),
  });
}

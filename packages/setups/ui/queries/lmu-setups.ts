import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import type { SaveLmuSetupRequest } from "@raceiq/client-platform/rpc/platform-routes";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";

export type { SaveLmuSetupRequest };

export interface LmuSetupFile {
  path: string;
  fileName: string;
  trackFolder: string;
  trackId: string | null;
  trackName: string;
  carId: string | null;
  carName: string | null;
  className: string | null;
  error: string | null;
}

export interface LmuSetupTrack {
  folder: string;
  trackId: string | null;
  trackName: string;
}

export interface LmuSetupListing {
  baseDir: string | null;
  tracks: LmuSetupTrack[];
  files: LmuSetupFile[];
  error: string | null;
}

export interface LmuSetupContent {
  fileName: string;
  path: string;
  contentBase64: string;
  sha256: string;
}

type ApiResponse = Pick<Response, "ok" | "status" | "statusText" | "text" | "json">;

async function readJson<T>(response: ApiResponse): Promise<T> {
  if (!response.ok) throw await errorFromResponse(response);
  return response.json() as Promise<T>;
}

export function useLmuSetupFiles() {
  return useQuery({
    queryKey: ["lmu-setup-files"],
    queryFn: async () => readJson<LmuSetupListing>(await client.api.lmu.setups.$get()),
    staleTime: 30_000,
  });
}

/** One setup file as it was on disk when opened; a refetch while someone edits it would replace what they started from. */
export function useLmuSetupContent(path: string | undefined) {
  return useQuery({
    queryKey: ["lmu-setup-content", path],
    queryFn: async () => readJson<LmuSetupContent>(await client.api.lmu["setup-content"].$get({ query: { path: path! } })),
    enabled: Boolean(path),
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function useSaveLmuSetup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: SaveLmuSetupRequest) => readJson<LmuSetupContent>(await client.api.lmu["save-setup"].$post({ json: request })),
    onSuccess: (saved) => {
      queryClient.setQueryData(["lmu-setup-content", saved.path], saved);
      void queryClient.invalidateQueries({ queryKey: ["lmu-setup-files"] });
    },
  });
}

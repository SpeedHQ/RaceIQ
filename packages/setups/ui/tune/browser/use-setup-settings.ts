import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import type { SettingsRequest, SettingsSource, SetupSettingGroup, TuneRow } from "./types";

export type LoadedSettings =
  | { state: "loading" }
  | { state: "error"; message: string; retry: () => void }
  | { state: "ready"; groups: SetupSettingGroup[] };

function failed(reason: unknown, retry: () => unknown): LoadedSettings {
  return { state: "error", message: reason instanceof Error ? reason.message : String(reason), retry: () => void retry() };
}

function readResult(request: SettingsRequest, result: UseQueryResult): LoadedSettings {
  if (result.isFetching && (result.isPending || result.isError)) return { state: "loading" };
  if (result.isError) return failed(result.error, result.refetch);
  if (result.isPending) return { state: "loading" };
  try {
    return { state: "ready", groups: request.toGroups(result.data) };
  } catch (reason) {
    return failed(reason, result.refetch);
  }
}

/** The settings of the given setups, in their order. Copies of one file share a single request. */
export function useSetupSettings(rows: readonly TuneRow[], source: SettingsSource): LoadedSettings[] {
  const sources = rows.map(source);
  const requests = new Map<string, SettingsRequest>();
  for (const entry of sources) if (!Array.isArray(entry)) requests.set(JSON.stringify(entry.queryKey), entry);
  const keys = [...requests.keys()];
  const results = useQueries({
    queries: [...requests.values()].map(({ queryKey, queryFn }) => ({ queryKey, queryFn, retry: false, staleTime: 30_000, refetchOnWindowFocus: false })),
  });
  return sources.map((entry) => Array.isArray(entry)
    ? { state: "ready", groups: entry }
    : readResult(entry, results[keys.indexOf(JSON.stringify(entry.queryKey))]!));
}

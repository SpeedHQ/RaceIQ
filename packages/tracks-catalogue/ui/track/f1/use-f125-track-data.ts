import { useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { setupIds } from "../setup-ids";
import type { F125TrackData, F125TrackSummary } from "./types";

function useF125TrackSlug(trackId: string): string | undefined {
  const { data: tracks = [] } = useQuery<F125TrackSummary[]>({
    queryKey: ["f125-tracks"],
    queryFn: () => client.api["f1-25"].tracks.$get().then((r) => r.json() as unknown as F125TrackSummary[]),
  });
  return tracks.find((t) => t.trackId === trackId)?.trackSlug;
}

function useF125TrackData(trackSlug: string | undefined): UseQueryResult<F125TrackData> {
  return useQuery<F125TrackData>({
    queryKey: ["f125-setups", trackSlug],
    queryFn: () => client.api["f1-25"].setups.$get({ query: { track: trackSlug! } }).then((r) => r.json() as unknown as F125TrackData),
    enabled: !!trackSlug,
  });
}

function f125SetupIds(setups: F125TrackData["setups"]): Map<F125TrackData["setups"][number], string> {
  return setupIds(setups, (s) => `${s.provider}|${s.author}|${s.lapTime}`);
}

export function useF125TrackSetups(trackId: string): {
  trackSlug: string | undefined;
  trackData: F125TrackData | undefined;
  isLoading: boolean;
  ids: ReturnType<typeof f125SetupIds>;
} {
  const trackSlug = useF125TrackSlug(trackId);
  const { data: trackData, isLoading } = useF125TrackData(trackSlug);
  const ids = useMemo(() => f125SetupIds(trackData?.setups ?? []), [trackData?.setups]);
  return { trackSlug, trackData, isLoading, ids };
}

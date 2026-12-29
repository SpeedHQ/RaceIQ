import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import type { F125TrackData, F125TrackSummary } from "./types";

export function useF125TrackSlug(trackId: string): string | undefined {
  const { data: tracks = [] } = useQuery<F125TrackSummary[]>({
    queryKey: ["f125-tracks"],
    queryFn: () => client.api["f1-25"].tracks.$get().then((r) => r.json() as unknown as F125TrackSummary[]),
  });
  return tracks.find((t) => t.trackId === trackId)?.trackSlug;
}

export function useF125TrackData(trackSlug: string | undefined): UseQueryResult<F125TrackData> {
  return useQuery<F125TrackData>({
    queryKey: ["f125-setups", trackSlug],
    queryFn: () => client.api["f1-25"].setups.$get({ query: { track: trackSlug! } }).then((r) => r.json() as unknown as F125TrackData),
    enabled: !!trackSlug,
  });
}

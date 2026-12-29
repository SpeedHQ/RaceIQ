import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AlignedLapSet, EncodedAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { decodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import { client } from "../rpc/platform-client";
import { errorFromResponse } from "../rpc/rpc-error";

type BaseRequest = { step: 1 };
type DetailRequest = { step: 0.1; start: number; end: number };
export type AlignedTelemetryRequest = BaseRequest | DetailRequest;
type AlignedTelemetryData = AlignedLapSet & { lapIds: number[] };

export function useAlignedTelemetry(lapIds: readonly number[], request: AlignedTelemetryRequest | null) {
  const ids = useMemo(() => [...lapIds], [lapIds]);
  const query = useQuery<AlignedTelemetryData>({
    queryKey: ["aligned-telemetry", ids, request],
    enabled: ids.length > 0 && request != null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: request?.step === 1 ? 30 * 60 * 1000 : 0,
    refetchOnMount: false,
    placeholderData:
      request?.step === 0.1
        ? (previous) => {
            if (!previous || previous.lapIds.length !== ids.length || previous.lapIds.some((id, index) => id !== ids[index])) return undefined;
            return previous;
          }
        : undefined,
    // Immutable recordings: let the shared request finish even if a view detaches.
    queryFn: async () => {
      if (!request) throw new Error("Aligned telemetry request unavailable");
      const res = await client.api.laps["aligned-telemetry"].$post({ json: { ids, ...request } });
      if (!res.ok) throw await errorFromResponse(res);
      const data = decodeAlignedLapSet((await res.json()) as EncodedAlignedLapSet);
      return { ...data, lapIds: ids };
    },
  });
  const error = query.error as (Error & { status?: number; code?: string }) | null;
  const blocked = (error?.status === 409 && error.code === "RECORDING_PROCESSING") ||
    (error?.status === 422 && error.code === "RECORDING_PROCESSING_FAILED");
  return {
    ...query,
    data: blocked && query.isError ? undefined : query.data,
  };
}

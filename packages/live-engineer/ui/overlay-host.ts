import { client } from "@raceiq/client-platform/rpc/platform-client";
import type { OverlayTalkKeyStatus } from "@raceiq/client-platform/rpc/platform-routes";
import { useQuery } from "@tanstack/react-query";

/** Shares its cache entry with the overlay page, which refreshes it. */
const OVERLAY_HOST_QUERY_KEY = ["overlays", "host"] as const;

export function useOverlayTalkKeyStatus(): OverlayTalkKeyStatus | undefined {
  return useQuery({
    queryKey: OVERLAY_HOST_QUERY_KEY,
    queryFn: async () => {
      const response = await client.api.overlays.host.$get();
      if (!response.ok) throw new Error(`overlay host status ${response.status}`);
      return await response.json();
    },
  }).data;
}

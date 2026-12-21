import { useQuery } from "@tanstack/react-query";
import type { LiveEngineerTtsStatus } from "../contracts/ui-host";
import { useLiveEngineerHost } from "./host";

const STARTING_POLL_MS = 1500;
const UNAVAILABLE_POLL_MS = 5000;

export function useLiveEngineerTtsStatus(active: boolean) {
  const { tts } = useLiveEngineerHost();
  return useQuery<LiveEngineerTtsStatus>({
    queryKey: ["live-engineer-tts"],
    queryFn: () => tts.status(),
    enabled: active,
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === "ready" ? false : state === "unavailable" ? UNAVAILABLE_POLL_MS : STARTING_POLL_MS;
    },
  });
}

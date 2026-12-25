import { useQuery } from "@tanstack/react-query";
import type { LiveEngineerTtsStatus } from "../contracts";
import { fetchTtsStatus } from "./rpc";

const STARTING_POLL_MS = 1500;
const UNAVAILABLE_POLL_MS = 5000;

export function useLiveEngineerTtsStatus(active: boolean) {
  return useQuery<LiveEngineerTtsStatus>({
    queryKey: ["live-engineer-tts"],
    queryFn: fetchTtsStatus,
    enabled: active,
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === "ready" ? false : state === "unavailable" ? UNAVAILABLE_POLL_MS : STARTING_POLL_MS;
    },
  });
}

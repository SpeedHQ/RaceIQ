import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LiveEngineerEngineStatus } from "@raceiq/live-engineer-core/engine-package";
import { useLiveEngineerHost } from "./host";

const engineQueryKey = ["live-engineer-engine"] as const;
const INSTALLING_POLL_MS = 1500;

export function useLiveEngineerEngineStatus(active: boolean) {
  const { engine } = useLiveEngineerHost();
  return useQuery<LiveEngineerEngineStatus>({
    queryKey: engineQueryKey,
    queryFn: () => engine.status(),
    enabled: active,
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => query.state.data?.state === "installing" ? INSTALLING_POLL_MS : false,
  });
}

export function useLiveEngineerEngineInstall() {
  const { engine } = useLiveEngineerHost();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => engine.install(),
    onSuccess: (status) => queryClient.setQueryData(engineQueryKey, status),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: engineQueryKey });
      void queryClient.invalidateQueries({ queryKey: ["live-engineer-tts"] });
    },
  });
}

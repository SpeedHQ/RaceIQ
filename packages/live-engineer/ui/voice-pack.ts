import { useFeatureFlag } from "@raceiq/runtime-config/feature-flags-react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import { useLiveEngineerHost } from "./host";
import { useLiveEngineerCalloutLanguage } from "./voices";

const liveEngineerVoicePackQueryKey = ["live-engineer-voice-pack"] as const;
const liveEngineerVoicePackInstallKey = ["live-engineer-voice-pack-install"] as const;

export function useLiveEngineerVoicePackStatus(enabled = true) {
  const { voicePack } = useLiveEngineerHost();
  const language = useLiveEngineerCalloutLanguage();
  return useQuery<LiveEngineerVoicePackStatus>({
    queryKey: [...liveEngineerVoicePackQueryKey, language],
    queryFn: () => voicePack.status(),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useLiveEngineerVoicePackMutation(action: "check" | "install") {
  const { voicePack } = useLiveEngineerHost();
  const queryClient = useQueryClient();
  const language = useLiveEngineerCalloutLanguage();
  return useMutation({
    mutationKey: action === "install" ? liveEngineerVoicePackInstallKey : ["live-engineer-voice-pack-check"],
    mutationFn: () => voicePack.run(action),
    onSuccess: (status) => queryClient.setQueryData([...liveEngineerVoicePackQueryKey, language], status),
    onSettled: () => queryClient.invalidateQueries({ queryKey: liveEngineerVoicePackQueryKey }),
  });
}

export function useLiveEngineerVoicePackOnboarding(active: boolean): { busy: boolean; ready: boolean } {
  const liveEngineerEnabled = useFeatureFlag("liveSpotterEngineer");
  const installPending = useIsMutating({ mutationKey: liveEngineerVoicePackInstallKey }) > 0;
  const status = useLiveEngineerVoicePackStatus(liveEngineerEnabled && active);
  return {
    busy: active && (installPending || Boolean(status.data?.installing)),
    ready: status.data?.state === "ready",
  };
}

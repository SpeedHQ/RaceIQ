import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { LiveEngineerVoicePackCollection, LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import { useLiveEngineerHost } from "./host";
import { useLiveEngineerCalloutLanguage } from "./voices";

const liveEngineerVoicePackQueryKey = ["live-engineer-voice-pack"] as const;
const liveEngineerVoicePackCollectionQueryKey = ["live-engineer-voice-packs"] as const;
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

function invalidateVoicePacks(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: liveEngineerVoicePackCollectionQueryKey }),
    queryClient.invalidateQueries({ queryKey: liveEngineerVoicePackQueryKey }),
    queryClient.invalidateQueries({ queryKey: ["live-engineer-voices"] }),
  ]);
}

export function useLiveEngineerVoicePacks(enabled = true) {
  const { voicePack } = useLiveEngineerHost();
  const language = useLiveEngineerCalloutLanguage();
  return useQuery<LiveEngineerVoicePackCollection>({
    queryKey: [...liveEngineerVoicePackCollectionQueryKey, language],
    queryFn: () => voicePack.list(),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useLiveEngineerVoicePackCheckAll() {
  const { voicePack } = useLiveEngineerHost();
  const queryClient = useQueryClient();
  const language = useLiveEngineerCalloutLanguage();
  return useMutation({
    mutationKey: ["live-engineer-voice-packs-check"],
    mutationFn: () => voicePack.checkAll(),
    onSuccess: (collection) => queryClient.setQueryData([...liveEngineerVoicePackCollectionQueryKey, language], collection),
    onSettled: () => invalidateVoicePacks(queryClient),
  });
}

export function useLiveEngineerVoicePackInstallLanguage() {
  const { voicePack } = useLiveEngineerHost();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: liveEngineerVoicePackInstallKey,
    mutationFn: (language: LiveEngineerCalloutLanguage) => voicePack.run("install", language),
    onSettled: () => invalidateVoicePacks(queryClient),
  });
}

export function useLiveEngineerVoicePackUpdateAll() {
  const { voicePack } = useLiveEngineerHost();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: liveEngineerVoicePackInstallKey,
    mutationFn: () => voicePack.updateAll(),
    onSettled: () => invalidateVoicePacks(queryClient),
  });
}

export function useLiveEngineerVoicePackRemove() {
  const { voicePack } = useLiveEngineerHost();
  const queryClient = useQueryClient();
  const language = useLiveEngineerCalloutLanguage();
  return useMutation({
    mutationKey: ["live-engineer-voice-pack-remove"],
    mutationFn: (target: LiveEngineerCalloutLanguage) => voicePack.remove(target),
    onSuccess: (collection) => queryClient.setQueryData([...liveEngineerVoicePackCollectionQueryKey, language], collection),
    onSettled: () => invalidateVoicePacks(queryClient),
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
    onSettled: () => invalidateVoicePacks(queryClient),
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

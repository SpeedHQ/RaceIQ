import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";

const STATUS_KEY = ["voice-chat-model"];

export interface SpeechModelHost {
  modelStatus: () => Promise<VoiceChatModelStatus>;
  installModel: () => Promise<VoiceChatModelStatus>;
}

export interface SpeechModel {
  status?: VoiceChatModelStatus;
  failed: boolean;
  installing: boolean;
  install(): void;
  /** Clears an earlier install failure and reads the status now. */
  check(): Promise<VoiceChatModelStatus>;
}

/** Status is only read, and an install only followed, while `enabled`. */
export function useSpeechModel({ modelStatus, installModel }: SpeechModelHost, enabled: boolean): SpeechModel {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: STATUS_KEY,
    queryFn: modelStatus,
    enabled,
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => (query.state.data?.state === "installing" ? 1000 : false),
  });
  const install = useMutation({
    mutationFn: installModel,
    onSuccess: (data) => queryClient.setQueryData(STATUS_KEY, data),
  });
  return {
    status: status.data,
    failed: status.isError || install.isError,
    installing: install.isPending,
    install: () => install.mutate(),
    check: () => {
      install.reset();
      return queryClient.fetchQuery({ queryKey: STATUS_KEY, queryFn: modelStatus, staleTime: 0, retry: false });
    },
  };
}

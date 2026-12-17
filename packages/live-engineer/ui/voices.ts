import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LiveEngineerMessages, LiveEngineerVoiceErrorCode } from "../contracts/ui-host";
import { useLiveEngineerHost } from "./host";

const VOICES_KEY = ["live-engineer-voices"];

const ERROR_MESSAGES = {
  "invalid-audio": "live_engineer_voice_err_invalid_audio",
  "invalid-name": "live_engineer_voice_err_invalid_name",
  "too-large": "live_engineer_voice_err_too_large",
  unavailable: "live_engineer_voice_err_unavailable",
  "export-failed": "live_engineer_voice_err_export_failed",
  failed: "live_engineer_voice_err_failed",
} as const satisfies Record<LiveEngineerVoiceErrorCode, keyof LiveEngineerMessages>;

export function voiceErrorMessage(m: LiveEngineerMessages, error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  const key = Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code as LiveEngineerVoiceErrorCode] : ERROR_MESSAGES.failed;
  return m[key]();
}

export function useLiveEngineerVoices() {
  const { voices } = useLiveEngineerHost();
  return useQuery({ queryKey: VOICES_KEY, queryFn: () => voices.list(), retry: false });
}

export function useLiveEngineerVoiceActions() {
  const { voices } = useLiveEngineerHost();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: VOICES_KEY });
  return {
    upload: useMutation({ mutationFn: (input: { file: File; name: string }) => voices.upload(input.file, input.name), onSuccess: invalidate }),
    select: useMutation({ mutationFn: (voiceId: string) => voices.select(voiceId), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: (voiceId: string) => voices.remove(voiceId), onSuccess: invalidate }),
  };
}

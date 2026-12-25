import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { resolveCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import type { LiveEngineerVoiceErrorCode } from "../contracts";
import { voices } from "./rpc";

const VOICES_KEY = ["live-engineer-voices"];

const ERROR_MESSAGES = {
  "invalid-audio": "live_engineer_voice_err_invalid_audio",
  "invalid-name": "live_engineer_voice_err_invalid_name",
  "too-large": "live_engineer_voice_err_too_large",
  unavailable: "live_engineer_voice_err_unavailable",
  "export-failed": "live_engineer_voice_err_export_failed",
  failed: "live_engineer_voice_err_failed",
} as const satisfies Record<LiveEngineerVoiceErrorCode, keyof typeof m>;

export function voiceErrorMessage(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  const key = Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code as LiveEngineerVoiceErrorCode] : ERROR_MESSAGES.failed;
  return m[key]();
}

// Read cached settings only: the onboarding voice-pack step mounts before the settings API unlocks.
export function useLiveEngineerCalloutLanguage() {
  const { displaySettings } = useSettings({ enabled: false });
  return resolveCalloutLanguage(displaySettings.liveEngineerCalloutLanguage, displaySettings.language ?? "en");
}

export function useLiveEngineerVoices() {
  const language = useLiveEngineerCalloutLanguage();
  return useQuery({ queryKey: [...VOICES_KEY, language], queryFn: () => voices.list(), retry: false });
}

export function useLiveEngineerVoiceActions() {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: VOICES_KEY });
  return {
    upload: useMutation({ mutationFn: (input: { file: File; name: string }) => voices.upload(input.file, input.name), onSuccess: invalidate }),
    select: useMutation({ mutationFn: (voiceId: string) => voices.select(voiceId), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: (voiceId: string) => voices.remove(voiceId), onSuccess: invalidate }),
  };
}

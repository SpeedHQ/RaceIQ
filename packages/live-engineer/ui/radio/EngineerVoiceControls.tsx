import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { WAKE_PHRASES } from "@raceiq/shared/platform/voice-chat/wake-word";
import { SpeechModelSetup, TalkButton, VoiceModeSwitch, VoiceWaveform } from "@raceiq/voice-input";
import { useState } from "react";
import type { ZeroArgMessageKey } from "../message-key";
import { useLiveEngineerCalloutLanguage } from "../voices";
import type { EngineerMicSnapshot, EngineerVoiceError } from "./engineer-mic";
import type { EngineerVoice } from "./useEngineerVoice";

const VOICE_ERRORS: Record<EngineerVoiceError, ZeroArgMessageKey> = {
  insecure: "ai_voice_error_insecure",
  denied: "ai_voice_error_denied",
  "no-mic": "ai_voice_error_no_mic",
  "mic-lost": "ai_voice_error_mic_lost",
  "mic-failed": "ai_voice_error_mic_failed",
  "model-missing": "ai_voice_error_model_missing",
  busy: "ai_voice_error_busy",
  "engine-failed": "ai_voice_error_engine_failed",
  connection: "ai_voice_error_connection",
};

/** Null while voice is off. */
export function voiceStatusKey({ phase, mode, talking }: EngineerMicSnapshot): ZeroArgMessageKey | null {
  if (phase === "off") return null;
  if (phase === "starting") return "race_engineer_voice_starting";
  return mode === "auto" || talking ? "ai_voice_state_listening" : "race_engineer_voice_ready";
}

/** What the driver says first, or null when the current mode does not need it. */
function useWakePhrase(): string | null {
  const language = useLiveEngineerCalloutLanguage();
  const { displaySettings: { aiChatVoiceMode, raceEngineerWakeWord } } = useSettings();
  return raceEngineerWakeWord && aiChatVoiceMode === "auto" ? WAKE_PHRASES[language][0]! : null;
}

export function EngineerWakeHint() {
  const language = useLiveEngineerCalloutLanguage();
  return <p>{m.race_engineer_voice_wake_hint({ phrase: WAKE_PHRASES[language][0]! })}</p>;
}

/** Hands-free and push to talk are shared with AI Chat; a running microphone follows the saved value. */
export function EngineerVoiceMode() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [saveError, setSaveError] = useState(false);
  const current = useWakePhrase() ? "wake-word" : displaySettings.aiChatVoiceMode;
  return <div className="space-y-1">
    <VoiceModeSwitch mode={current} extra={{ mode: "wake-word", label: m.race_engineer_voice_mode_wake() }} onChange={(mode) => {
      setSaveError(false);
      if (mode === current) return;
      saveSettings.mutate({ aiChatVoiceMode: mode === "wake-word" ? "auto" : mode, raceEngineerWakeWord: mode === "wake-word" }, { onError: () => setSaveError(true) });
    }} />
    {saveError && <p role="alert" className="text-xs text-status-danger">{m.race_engineer_settings_save_failed()}</p>}
  </div>;
}

/** The switch that turns listening on and off, with what he hears below it. */
export function EngineerVoiceSwitch({ voice }: { voice: EngineerVoice }) {
  const { snapshot, setup } = voice;
  const status = voiceStatusKey(snapshot);
  const wakePhrase = useWakePhrase();
  const isAwaitingPhrase = wakePhrase !== null && snapshot.phase === "on" && snapshot.mode === "auto";
  return <div className="space-y-3">
    <SettingRow id="talk-by-voice" label={m.race_engineer_settings_voice_title()}>
      <Switch aria-label={m.race_engineer_settings_voice_title()} checked={snapshot.phase !== "off" || setup.open} onCheckedChange={(on) => on ? voice.start() : voice.stop()} />
    </SettingRow>
    <p role="status" aria-live="polite" className="text-sm empty:hidden">{isAwaitingPhrase ? m.race_engineer_voice_wake_ready({ phrase: wakePhrase }) : status ? m[status]() : ""}</p>
    <VoiceActivity voice={voice} />
  </div>;
}

export function EngineerVoiceControls({ voice }: { voice: EngineerVoice }) {
  return <div className="space-y-3">
    <EngineerVoiceSwitch voice={voice} />
    <EngineerVoiceMode />
  </div>;
}

/** What the microphone picks up, and what stops it from working. */
export function VoiceActivity({ voice: { snapshot, setup, mic, begin, stop } }: { voice: EngineerVoice }) {
  const active = snapshot.phase !== "off";
  const text = snapshot.partial || snapshot.heard;
  return <>
    {setup.open && !active && <SpeechModelSetup model={setup.model} onBegin={begin} onCancel={stop} />}
    {active && <div className="flex flex-col items-center gap-2">
      <VoiceWaveform source={mic} />
      {snapshot.mode === "push-to-talk" && <TalkButton talking={snapshot.talking} disabled={snapshot.phase !== "on"} onTalk={(talking) => mic.setTalking(talking)} />}
      {text && <p className="max-w-full break-words text-sm text-app-text-muted">{text}</p>}
    </div>}
    {snapshot.error && <p role="alert" className="text-sm text-status-danger">{m[VOICE_ERRORS[snapshot.error]]()}</p>}
  </>;
}

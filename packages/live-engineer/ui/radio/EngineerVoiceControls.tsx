import { WAKE_PHRASES } from "@raceiq/shared/platform/voice-chat/wake-word";
import { SpeechModelSetup, TalkButton, VoiceModeSwitch, VoiceWaveform } from "@raceiq/voice-input";
import { useState } from "react";
import type { ZeroArgMessageKey } from "../../contracts/ui-host";
import { Button, useMessages, useSaveSettings, useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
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
  const m = useMessages();
  const language = useLiveEngineerCalloutLanguage();
  return <p className="text-xs text-app-text-muted">{m.race_engineer_voice_wake_hint({ phrase: WAKE_PHRASES[language][0]! })}</p>;
}

/** Hands-free and push to talk are shared with AI Chat; a running microphone follows the saved value. */
export function EngineerVoiceMode() {
  const m = useMessages();
  const { voiceInputUi } = useLiveEngineerHost();
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [saveError, setSaveError] = useState(false);
  const current = useWakePhrase() ? "wake-word" : displaySettings.aiChatVoiceMode;
  return <div className="space-y-1">
    <VoiceModeSwitch ui={voiceInputUi} mode={current} extra={{ mode: "wake-word", label: m.race_engineer_voice_mode_wake() }} onChange={(mode) => {
      setSaveError(false);
      if (mode === current) return;
      saveSettings.mutate({ aiChatVoiceMode: mode === "wake-word" ? "auto" : mode, raceEngineerWakeWord: mode === "wake-word" }, { onError: () => setSaveError(true) });
    }} />
    {saveError && <p role="alert" className="text-xs text-status-danger">{m.race_engineer_settings_save_failed()}</p>}
  </div>;
}

export function EngineerVoiceControls({ voice }: { voice: EngineerVoice }) {
  const m = useMessages();
  const { voiceInputUi } = useLiveEngineerHost();
  const { snapshot, setup, mic } = voice;
  const active = snapshot.phase !== "off";
  const status = voiceStatusKey(snapshot);
  const wakePhrase = useWakePhrase();
  const isAwaitingPhrase = wakePhrase !== null && snapshot.phase === "on" && snapshot.mode === "auto";
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <EngineerVoiceMode />
      {active
        ? <Button type="button" variant="app-outline" size="app-sm" onClick={voice.stop}>{m.race_engineer_voice_stop()}</Button>
        : !setup.open && <Button type="button" variant="app-outline" size="app-sm" onClick={voice.start}>{m.race_engineer_voice_start()}</Button>}
    </div>
    <p role="status" aria-live="polite" className="text-sm">{isAwaitingPhrase ? m.race_engineer_voice_wake_ready({ phrase: wakePhrase }) : status ? m[status]() : ""}</p>
    {setup.open && !active && <SpeechModelSetup ui={voiceInputUi} model={setup.model} onBegin={voice.begin} onCancel={voice.stop} />}
    {active && <div className="flex flex-col items-center gap-2">
      <VoiceWaveform source={mic} />
      {snapshot.mode === "push-to-talk" && <TalkButton ui={voiceInputUi} talking={snapshot.talking} disabled={snapshot.phase !== "on"} onTalk={(talking) => mic.setTalking(talking)} />}
      {snapshot.partial && <p className="max-w-full break-words text-sm text-app-text-muted">{snapshot.partial}</p>}
    </div>}
    {snapshot.error && <p role="alert" className="text-sm text-status-danger">{m[VOICE_ERRORS[snapshot.error]]()}</p>}
  </div>;
}

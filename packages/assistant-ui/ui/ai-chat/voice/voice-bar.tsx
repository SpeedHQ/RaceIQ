import { AuiIf, ComposerPrimitive } from "@assistant-ui/react";
import { SpeechModelSetup, TalkButton, type VoiceInputUi, VoiceModeSwitch, VoiceWaveform } from "@raceiq/voice-input";
import { Loader2, Mic, MicOff, X } from "lucide-react";
import type { AssistantUiMessages } from "../../../contracts";
import { useAssistantUiHost } from "../../host";
import { Button } from "../../host-components";
import type { SpeechNotice } from "./speech-queue";
import type { VoiceError, VoicePhase } from "./turn-machine";
import { useVoiceControls, type VoiceControls } from "./voice-context";
import type { VoiceSnapshot } from "./voice-session";

const ERRORS: Record<VoiceError | SpeechNotice, keyof AssistantUiMessages> = {
  insecure: "ai_voice_error_insecure",
  denied: "ai_voice_error_denied",
  "no-mic": "ai_voice_error_no_mic",
  "mic-lost": "ai_voice_error_mic_lost",
  "mic-failed": "ai_voice_error_mic_failed",
  "model-missing": "ai_voice_error_model_missing",
  busy: "ai_voice_error_busy",
  "engine-failed": "ai_voice_error_engine_failed",
  connection: "ai_voice_error_connection",
  "tts-missing": "ai_voice_error_tts_missing",
  "tts-start-failed": "ai_voice_error_tts_start_failed",
  "tts-crashed": "ai_voice_error_tts_crashed",
  "tts-failed": "ai_voice_error_tts_failed",
};

const PHASES = {
  loading: "ai_voice_state_loading",
  listening: "ai_voice_state_listening",
  thinking: "ai_voice_state_thinking",
  speaking: "ai_voice_state_speaking",
} as const satisfies Partial<Record<VoicePhase, keyof AssistantUiMessages>>;

function useVoiceInputUi(): VoiceInputUi {
  const { m, formatBytes } = useAssistantUiHost();
  return { m, Button, formatBytes };
}

function useErrorMessage() {
  const { m } = useAssistantUiHost();
  return (key: keyof typeof ERRORS) => (m[ERRORS[key]] as () => string)();
}

export function VoiceBar() {
  const voice = useVoiceControls();
  const { m } = useAssistantUiHost();
  const ui = useVoiceInputUi();
  const message = useErrorMessage();
  if (!voice) return null;
  const { snapshot, session, setup } = voice;
  const active = session.active;
  const problem = active ? null : (snapshot.error ?? snapshot.notice);
  if (!active && !setup.open && !problem) return null;

  return (
    <div role="group" aria-label={m.ai_voice_title()} className="flex flex-col items-center gap-2 py-2 text-center text-app-compact">
      {problem && (
        <div className="flex items-center justify-center gap-2">
          <p role="alert" className="text-status-danger">{message(problem)}</p>
          <Button type="button" variant="app-outline" size="icon-xs" aria-label={m.common_close()} title={m.common_close()} onClick={voice.close}><X /></Button>
        </div>
      )}
      {setup.open && !active && <SpeechModelSetup ui={ui} model={setup.model} onBegin={voice.begin} onCancel={voice.close} />}
      {active && <ActivePanel voice={voice} />}
    </div>
  );
}

function ActivePanel({ voice }: { voice: VoiceControls }) {
  const { snapshot, session } = voice;
  const ui = useVoiceInputUi();
  const message = useErrorMessage();
  return (
    <>
      <ActiveStatus snapshot={snapshot} />
      <VoiceWaveform source={session} />
      {snapshot.mode === "push-to-talk" && <TalkButton ui={ui} talking={snapshot.talking} disabled={snapshot.phase === "loading" || snapshot.muted} onTalk={(talking) => session.setTalking(talking)} />}
      {snapshot.partial && <p className="max-w-full break-words text-app-text-muted">{snapshot.partial}</p>}
      {snapshot.notice && <p role="alert" className="text-status-danger">{message(snapshot.notice)}</p>}
      <ActiveControls voice={voice} />
    </>
  );
}

function ActiveStatus({ snapshot }: { snapshot: VoiceSnapshot }) {
  const { m } = useAssistantUiHost();
  const phase = snapshot.preparing ? m.ai_voice_state_preparing() : snapshot.phase in PHASES ? m[PHASES[snapshot.phase as keyof typeof PHASES]]() : "";
  return (
    <div className="flex min-h-7 items-center justify-center gap-2">
      <StatusIndicator snapshot={snapshot} />
      <p role="status" aria-live="polite" className="min-w-0 font-medium">
        {snapshot.muted && snapshot.phase === "listening" ? m.ai_voice_state_muted() : phase}
      </p>
      <AuiIf condition={(s) => s.thread.isRunning}>
        <ComposerPrimitive.Cancel render={<Button type="button" variant="app-outline" size="app-sm" />}>{m.ai_chat_stop_generating()}</ComposerPrimitive.Cancel>
      </AuiIf>
    </div>
  );
}

function StatusIndicator({ snapshot }: { snapshot: VoiceSnapshot }) {
  const busy = snapshot.preparing || snapshot.phase === "loading" || snapshot.phase === "thinking";
  if (busy) return <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-app-accent" />;
  const listening = snapshot.phase === "listening" && !snapshot.muted;
  return <span aria-hidden="true" className={listening ? "size-2 rounded-full bg-app-accent motion-safe:animate-pulse" : "size-2 rounded-full bg-app-text-muted"} />;
}

function ActiveControls({ voice }: { voice: VoiceControls }) {
  const { m } = useAssistantUiHost();
  const ui = useVoiceInputUi();
  const { snapshot, session } = voice;
  const muteLabel = snapshot.muted ? m.ai_voice_unmute() : m.ai_voice_mute();
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <VoiceModeSwitch ui={ui} mode={snapshot.mode} onChange={voice.setMode} />
      <Button type="button" variant="app-outline" size="icon-sm" aria-pressed={snapshot.muted} aria-label={muteLabel} title={muteLabel} onClick={() => session.setMuted(!snapshot.muted)}>
        {snapshot.muted ? <MicOff /> : <Mic />}
      </Button>
      <Button type="button" autoFocus variant="destructive" size="icon-sm" aria-label={m.ai_voice_stop()} title={m.ai_voice_stop()} onClick={voice.close}><X /></Button>
    </div>
  );
}

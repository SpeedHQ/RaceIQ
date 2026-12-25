import { AuiIf, ComposerPrimitive } from "@assistant-ui/react";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { Loader2, Mic, MicOff, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import type { AssistantUiMessages } from "../../../contracts";
import { useAssistantUiHost } from "../../host";
import { Button } from "../../host-components";
import type { SpeechNotice } from "./speech-queue";
import type { VoiceError, VoicePhase } from "./turn-machine";
import { useVoiceControls, type VoiceControls } from "./voice-context";
import type { VoiceSession, VoiceSnapshot } from "./voice-session";
import { VoiceWaveform } from "./voice-waveform";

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

const MODEL_STATES = {
  installed: "ai_voice_model_installed",
  installing: "ai_voice_model_installing",
  unsupported: "ai_voice_model_unsupported",
  missing: "ai_voice_model_missing",
} as const satisfies Record<VoiceChatModelStatus["state"], keyof AssistantUiMessages>;

function useErrorMessage() {
  const { m } = useAssistantUiHost();
  return (key: keyof typeof ERRORS) => (m[ERRORS[key]] as () => string)();
}

export function VoiceBar() {
  const voice = useVoiceControls();
  const { m } = useAssistantUiHost();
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
      {setup.open && !active && <SetupPanel voice={voice} />}
      {active && <ActivePanel voice={voice} />}
    </div>
  );
}

function SetupPanel({ voice }: { voice: VoiceControls }) {
  const { m, formatBytes } = useAssistantUiHost();
  const { setup } = voice;
  return (
    <div className="flex flex-wrap items-center justify-center gap-2" aria-live="polite">
      {setup.status && (
        <p>
          {setup.status.downloadBytes > 0 && `${m.ai_voice_model_size({ size: formatBytes(setup.status.downloadBytes) })} · `}
          {m[MODEL_STATES[setup.status.state]]()}
        </p>
      )}
      {setup.status?.error && <p role="alert" className="text-status-danger">{m.ai_voice_install_failed({ reason: setup.status.error })}</p>}
      {setup.failed && <p role="alert" className="text-status-danger">{m.ai_voice_status_failed()}</p>}
      <SetupActions voice={voice} />
    </div>
  );
}

function SetupActions({ voice }: { voice: VoiceControls }) {
  const { m } = useAssistantUiHost();
  const { setup } = voice;
  const state = setup.status?.state;
  return (
    <>
      {state === "missing" && (
        <Button type="button" variant="app-primary" size="app-sm" disabled={setup.installing} onClick={voice.install}>
          {setup.status?.error ? m.ai_voice_install_retry() : m.ai_voice_install()}
        </Button>
      )}
      {state === "installed" && <Button type="button" variant="app-primary" size="app-sm" onClick={voice.begin}>{m.ai_voice_begin()}</Button>}
      <Button type="button" variant="app-outline" size="app-sm" onClick={voice.close}>{m.common_cancel()}</Button>
    </>
  );
}

interface ActiveProps {
  snapshot: VoiceSnapshot;
  session: VoiceSession;
}

function ActivePanel({ voice }: { voice: VoiceControls }) {
  const { snapshot, session } = voice;
  const message = useErrorMessage();
  return (
    <>
      <ActiveStatus snapshot={snapshot} />
      <VoiceWaveform session={session} />
      {snapshot.mode === "push-to-talk" && <TalkButton snapshot={snapshot} session={session} />}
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
  const { snapshot, session } = voice;
  const muteLabel = snapshot.muted ? m.ai_voice_unmute() : m.ai_voice_mute();
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <div role="group" aria-label={m.ai_voice_mode()} className="flex gap-1">
        {(["auto", "push-to-talk"] as const).map((mode) => (
          <Button key={mode} type="button" aria-pressed={snapshot.mode === mode} variant={snapshot.mode === mode ? "app-primary" : "app-outline"} size="app-sm" onClick={() => voice.setMode(mode)}>
            {mode === "auto" ? m.ai_voice_mode_auto() : m.ai_voice_mode_ptt()}
          </Button>
        ))}
      </div>
      <Button type="button" variant="app-outline" size="icon-sm" aria-pressed={snapshot.muted} aria-label={muteLabel} title={muteLabel} onClick={() => session.setMuted(!snapshot.muted)}>
        {snapshot.muted ? <MicOff /> : <Mic />}
      </Button>
      <Button type="button" autoFocus variant="destructive" size="icon-sm" aria-label={m.ai_voice_stop()} title={m.ai_voice_stop()} onClick={voice.close}><X /></Button>
    </div>
  );
}

function TalkButton({ snapshot, session }: ActiveProps) {
  const { m } = useAssistantUiHost();
  const holdKey = (event: KeyboardEvent, talking: boolean) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    session.setTalking(talking);
  };
  return (
    <Button
      type="button"
      variant={snapshot.talking ? "app-primary" : "app-outline"}
      size="app-md"
      aria-pressed={snapshot.talking}
      disabled={snapshot.phase === "loading" || snapshot.muted}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); session.setTalking(true); }}
      onPointerUp={() => session.setTalking(false)}
      onPointerCancel={() => session.setTalking(false)}
      onBlur={() => session.setTalking(false)}
      onKeyDown={(event) => holdKey(event, true)}
      onKeyUp={(event) => holdKey(event, false)}
    >
      {m.ai_voice_hold_to_talk()}
    </Button>
  );
}

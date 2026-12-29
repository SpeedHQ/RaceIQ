import { AuiIf, ComposerPrimitive } from "@assistant-ui/react";
import { TalkButton, VoiceModeSwitch } from "@raceiq/voice-input";
import { Mic, MicOff, Square, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";
import type { SpeechNotice } from "./speech-queue";
import type { VoiceError, VoicePhase } from "./turn-machine";
import { useVoiceControls, type VoiceControls } from "./voice-context";
import type { VoiceSnapshot } from "./voice-session";
import { VoiceSetup } from "./voice-setup";
import { VoiceWave } from "./voice-wave";

const ERRORS = {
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
} as const satisfies Record<VoiceError | SpeechNotice, keyof typeof m>;

const PHASES = {
  loading: "ai_voice_state_loading",
  listening: "ai_voice_state_listening",
  thinking: "ai_voice_state_thinking",
  speaking: "ai_voice_state_speaking",
} as const satisfies Partial<Record<VoicePhase, keyof typeof m>>;

const ROUND_BUTTON = "size-11 !rounded-full bg-app-selected text-app-text hover:bg-app-border hover:text-app-text [&_svg]:size-[18px]";
// The shared voice controls bring their own colors, so these rules have to win.
const HOLD_BUTTON = "w-full [&>button]:!h-11 [&>button]:w-full [&>button]:touch-none [&>button]:!rounded-full [&>button]:!border-transparent [&>button]:!bg-app-text [&>button]:!font-semibold [&>button]:!text-app-card [&>button[aria-pressed=true]]:!bg-status-success";
const MODE_SWITCH = "-ms-2 text-app-label [&>div]:gap-0 [&_button]:!h-[26px] [&_button]:!rounded-full [&_button]:!border-transparent [&_button]:!bg-transparent [&_button]:!px-3 [&_button]:!text-app-text-muted [&_button:hover]:!text-app-text [&_button[aria-pressed=true]]:!bg-app-selected [&_button[aria-pressed=true]]:!text-app-text pointer-coarse:[&_button]:!h-11";

/** Takes the place of the message box while voice chat is on; its setup and errors show above the box. */
export function VoiceBar() {
  const voice = useVoiceControls();
  if (!voice) return null;
  const { snapshot, session, setup } = voice;
  const active = session.active;
  const problem = active ? null : (snapshot.error ?? snapshot.notice);
  if (!active && !setup.open && !problem) return null;

  return (
    <div role="group" aria-label={m.ai_voice_title()} className="flex flex-col gap-2 text-app-detail">
      {problem && (
        <div className="flex items-center gap-2 rounded-[22px] bg-app-card-raised py-1.5 ps-4 pe-1.5">
          <p role="alert" className="min-w-0 flex-1 text-status-danger">{m[ERRORS[problem]]()}</p>
          <Button type="button" variant="app-ghost" size="icon" className={ROUND_BUTTON} aria-label={m.common_close()} title={m.common_close()} onClick={voice.close}><X /></Button>
        </div>
      )}
      {setup.open && !active && <VoiceSetup model={setup.model} onBegin={voice.begin} onCancel={voice.close} />}
      {active && <ActiveBar voice={voice} />}
    </div>
  );
}

function ActiveBar({ voice }: { voice: VoiceControls }) {
  const { snapshot, session } = voice;
  const muteLabel = snapshot.muted ? m.ai_voice_unmute() : m.ai_voice_mute();
  const busy = snapshot.preparing || snapshot.phase === "loading" || snapshot.phase === "thinking";
  return (
    <>
      {snapshot.notice && <p role="alert" className="px-1 text-status-danger">{m[ERRORS[snapshot.notice]]()}</p>}
      <div className="flex items-center gap-2 rounded-[28px] bg-app-card-raised p-1.5">
        <Button type="button" variant="app-ghost" size="icon" className={cn(ROUND_BUTTON, snapshot.muted && "bg-app-text text-app-card hover:bg-app-text-secondary hover:text-app-card")} aria-pressed={snapshot.muted} aria-label={muteLabel} title={muteLabel} onClick={() => session.setMuted(!snapshot.muted)}>
          {snapshot.muted ? <MicOff /> : <Mic />}
        </Button>
        <div className="flex min-w-0 flex-1 flex-col items-center gap-[3px] text-center">
          {snapshot.mode === "push-to-talk"
            ? <div className={HOLD_BUTTON}><TalkButton talking={snapshot.talking} disabled={snapshot.phase === "loading" || snapshot.muted} onTalk={(talking) => session.setTalking(talking)} /></div>
            : <VoiceWave source={session} busy={busy} />}
          <p role="status" aria-live="polite" className="max-w-full leading-tight text-app-text-secondary">{stateText(snapshot)}</p>
        </div>
        <AuiIf condition={(s) => s.thread.isRunning}>
          <ComposerPrimitive.Cancel render={<Button type="button" variant="app-ghost" size="icon" className={ROUND_BUTTON} aria-label={m.ai_chat_stop_generating()} title={m.ai_chat_stop_generating()} />}><Square className="fill-current" /></ComposerPrimitive.Cancel>
        </AuiIf>
        <Button type="button" autoFocus variant="app-ghost" size="icon" className={cn(ROUND_BUTTON, "hover:bg-status-danger hover:text-status-danger-foreground")} aria-label={m.ai_voice_stop()} title={m.ai_voice_stop()} onClick={voice.close}><X /></Button>
      </div>
    </>
  );
}

function stateText({ preparing, phase, muted }: VoiceSnapshot): string {
  if (muted && phase === "listening") return m.ai_voice_state_muted();
  if (preparing) return m.ai_voice_state_preparing();
  return phase in PHASES ? m[PHASES[phase as keyof typeof PHASES]]() : "";
}

/** Hands-free or push to talk, for the chat footer while voice chat is on. */
export function VoiceFooterMode({ voice }: { voice: VoiceControls }) {
  return <div className={MODE_SWITCH}><VoiceModeSwitch mode={voice.snapshot.mode} onChange={voice.setMode} /></div>;
}

/** The words heard so far, as the question they are about to become. */
export function PartialQuestion() {
  const voice = useVoiceControls();
  const partial = voice?.session.active ? voice.snapshot.partial : "";
  const bubble = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = partial ? bubble.current?.closest('[data-slot="aui_thread-viewport"]') : null;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [partial]);
  if (!partial) return null;
  return <div ref={bubble} data-slot="aui_partial-question" className="ms-auto max-w-[86%] rounded-[18px] rounded-br-[5px] bg-app-selected px-[15px] py-[9px] text-app-subtext leading-relaxed text-app-text-muted wrap-anywhere">{partial}</div>;
}

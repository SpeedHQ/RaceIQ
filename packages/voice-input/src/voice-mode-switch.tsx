import type { VoiceChatMode } from "@raceiq/shared/platform/voice-chat/protocol";
import type { VoiceInputUi } from "./ui";

export function VoiceModeSwitch({ ui: { m, Button }, mode: current, onChange }: {
  ui: Pick<VoiceInputUi, "m" | "Button">;
  mode: VoiceChatMode;
  onChange: (mode: VoiceChatMode) => void;
}) {
  return (
    <div role="group" aria-label={m.ai_voice_mode()} className="flex gap-1">
      {(["auto", "push-to-talk"] as const).map((mode) => (
        <Button key={mode} type="button" aria-pressed={current === mode} variant={current === mode ? "app-primary" : "app-outline"} size="app-sm" onClick={() => onChange(mode)}>
          {mode === "auto" ? m.ai_voice_mode_auto() : m.ai_voice_mode_ptt()}
        </Button>
      ))}
    </div>
  );
}

import type { VoiceChatMode } from "@raceiq/shared/platform/voice-chat/protocol";
import type { VoiceInputUi } from "./ui";

/** `extra` is a mode of the using feature alone, shown between the shared ones. */
export function VoiceModeSwitch<Extra extends string = never>({ ui: { m, Button }, mode: current, extra, onChange }: {
  ui: Pick<VoiceInputUi, "m" | "Button">;
  mode: VoiceChatMode | Extra;
  extra?: { mode: Extra; label: string };
  onChange: (mode: VoiceChatMode | Extra) => void;
}) {
  const modes: { mode: VoiceChatMode | Extra; label: string }[] = [
    { mode: "auto", label: m.ai_voice_mode_auto() },
    ...(extra ? [extra] : []),
    { mode: "push-to-talk", label: m.ai_voice_mode_ptt() },
  ];
  return (
    <div role="group" aria-label={m.ai_voice_mode()} className="flex flex-wrap gap-1">
      {modes.map(({ mode, label }) => (
        <Button key={mode} type="button" aria-pressed={current === mode} variant={current === mode ? "app-primary" : "app-outline"} size="app-sm" onClick={() => onChange(mode)}>
          {label}
        </Button>
      ))}
    </div>
  );
}

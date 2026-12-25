import type { KeyboardEvent } from "react";
import type { VoiceInputUi } from "./ui";

export function TalkButton({ ui: { m, Button }, talking, disabled, onTalk }: {
  ui: Pick<VoiceInputUi, "m" | "Button">;
  talking: boolean;
  disabled: boolean;
  onTalk: (talking: boolean) => void;
}) {
  const holdKey = (event: KeyboardEvent, held: boolean) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    onTalk(held);
  };
  return (
    <Button
      type="button"
      variant={talking ? "app-primary" : "app-outline"}
      size="app-md"
      aria-pressed={talking}
      disabled={disabled}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); onTalk(true); }}
      onPointerUp={() => onTalk(false)}
      onPointerCancel={() => onTalk(false)}
      onBlur={() => onTalk(false)}
      onKeyDown={(event) => holdKey(event, true)}
      onKeyUp={(event) => holdKey(event, false)}
    >
      {m.ai_voice_hold_to_talk()}
    </Button>
  );
}

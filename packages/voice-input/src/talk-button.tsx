import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { KeyboardEvent } from "react";

export function TalkButton({ talking, disabled, onTalk }: {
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

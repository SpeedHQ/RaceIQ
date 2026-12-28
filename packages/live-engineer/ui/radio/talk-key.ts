import { OVERLAY_EDIT_HOTKEY } from "@raceiq/runtime-config/overlay-hide-hotkey";
import { hotkeyFromEvent } from "@raceiq/runtime-config/overlay-hotkey-event";

const TYPING_SELECTOR = "input:not([type='range'], [type='checkbox'], [type='radio'], [type='button']), textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox'], [role='searchbox']";

export function isReservedTalkKey(key: string, hideHotkey: string | undefined): boolean {
  return key === OVERLAY_EDIT_HOTKEY || key === hideHotkey;
}

function isTyping(target: EventTarget | null): boolean {
  const element = target as Partial<Element> | null;
  return !!element?.closest?.(TYPING_SELECTOR);
}

/** Holds to talk while `key` is down in this window. Keys pressed in a text field are typing, never talking. */
export function listenForTalkKey(target: Window, key: string, onTalk: (held: boolean) => void): () => void {
  let heldCode: string | null = null;
  const release = () => {
    if (heldCode === null) return;
    heldCode = null;
    onTalk(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (hotkeyFromEvent(event) !== key || isTyping(event.target)) return;
    event.preventDefault();
    if (event.repeat || heldCode !== null) return;
    heldCode = event.code;
    onTalk(true);
  };
  const onKeyUp = (event: KeyboardEvent) => { if (event.code === heldCode) release(); };
  target.addEventListener("keydown", onKeyDown);
  target.addEventListener("keyup", onKeyUp);
  target.addEventListener("blur", release);
  return () => {
    target.removeEventListener("keydown", onKeyDown);
    target.removeEventListener("keyup", onKeyUp);
    target.removeEventListener("blur", release);
    release();
  };
}

import { formatOverlayHotkey, OVERLAY_EDIT_HOTKEY, type OverlayHotkeyModifier } from "@raceiq/runtime-config/overlay-hide-hotkey";

const KEY_CODE_PATTERN = /^(?:Key([A-Z])|Digit([0-9])|(F(?:[1-9]|1[0-9]|2[0-4])))$/;
const TYPING_SELECTOR = "input:not([type='range'], [type='checkbox'], [type='radio'], [type='button']), textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox'], [role='searchbox']";

type KeyPress = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

/** Canonical talk key: any modifiers, then a letter, digit or F-key. Unlike the overlay hotkey, a modifier is optional. */
export function talkKeyFromEvent(event: KeyPress): string | null {
  const match = KEY_CODE_PATTERN.exec(event.code);
  if (!match) return null;
  const modifiers = new Set<OverlayHotkeyModifier>();
  if (event.ctrlKey) modifiers.add("Ctrl");
  if (event.altKey) modifiers.add("Alt");
  if (event.shiftKey) modifiers.add("Shift");
  if (event.metaKey) modifiers.add("Super");
  return formatOverlayHotkey(modifiers, (match[1] ?? match[2] ?? match[3])!);
}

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
    if (talkKeyFromEvent(event) !== key || isTyping(event.target)) return;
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

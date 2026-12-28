import { formatOverlayHotkey, type OverlayHotkeyModifier } from "./overlay-hide-hotkey";

const KEY_CODE_PATTERN = /^(?:Key([A-Z])|Digit([0-9])|(F(?:[1-9]|1[0-9]|2[0-4])))$/;

/** Any modifiers, then a letter, digit or F-key. A modifier is optional here, unlike in a valid hide hotkey. */
export function hotkeyFromEvent(event: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  const match = KEY_CODE_PATTERN.exec(event.code);
  if (!match) return null;
  const modifiers = new Set<OverlayHotkeyModifier>();
  if (event.ctrlKey) modifiers.add("Ctrl");
  if (event.altKey) modifiers.add("Alt");
  if (event.shiftKey) modifiers.add("Shift");
  if (event.metaKey) modifiers.add("Super");
  return formatOverlayHotkey(modifiers, (match[1] ?? match[2] ?? match[3])!);
}

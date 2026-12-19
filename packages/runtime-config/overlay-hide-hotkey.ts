export const OVERLAY_HOTKEY_MODIFIERS = ["Ctrl", "Alt", "Shift", "Super"] as const;
export type OverlayHotkeyModifier = (typeof OVERLAY_HOTKEY_MODIFIERS)[number];

export const DEFAULT_OVERLAY_HIDE_HOTKEY = "Alt+1";
export const OVERLAY_EDIT_HOTKEY = "Ctrl+Shift+O";

const KEY_PATTERN = /^(?:[A-Z]|[0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/;

/** Canonical form: one or more modifiers in `OVERLAY_HOTKEY_MODIFIERS` order, then one key (A-Z, 0-9, F1-F24). */
export function isOverlayHotkey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("+");
  const key = parts.pop();
  if (!key || !KEY_PATTERN.test(key) || parts.length === 0) return false;
  let last = -1;
  for (const part of parts) {
    const index = OVERLAY_HOTKEY_MODIFIERS.indexOf(part as OverlayHotkeyModifier);
    if (index <= last) return false;
    last = index;
  }
  return true;
}

/** A valid hide hotkey: canonical and not the edit hotkey. */
export function isOverlayHideHotkey(value: unknown): value is string {
  return isOverlayHotkey(value) && value !== OVERLAY_EDIT_HOTKEY;
}

export function formatOverlayHotkey(modifiers: ReadonlySet<OverlayHotkeyModifier>, key: string): string {
  return [...OVERLAY_HOTKEY_MODIFIERS.filter((modifier) => modifiers.has(modifier)), key].join("+");
}

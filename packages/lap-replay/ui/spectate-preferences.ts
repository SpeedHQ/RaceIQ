export function readSceneMode<T extends string>(key: string, fallback: T, modes: readonly T[], previouslySaved?: () => T | undefined): T {
  try {
    const stored = localStorage.getItem(key);
    if (stored === null) return previouslySaved?.() ?? fallback;
    return modes.find((mode) => mode === stored) ?? fallback;
  } catch {
    return fallback;
  }
}

export function readToolbarToggle(key: string, defaultValue: boolean): boolean {
  try {
    const stored = localStorage.getItem(key);
    if (stored === "true") return true;
    if (stored === "false") return false;
  } catch {
    /* Storage may be unavailable. */
  }
  return defaultValue;
}

export const WINDOW_STORAGE_KEY = "spectate-chart-window-seconds";

export function readWindowSeconds(): 5 | 10 {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(WINDOW_STORAGE_KEY) === "5" ? 5 : 10; }
  catch { return 10; }
}

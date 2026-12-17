import { useEffect, useState } from "react";
import { readSceneMode } from "./spectate-preferences";

export function useSceneMode<T extends string>(key: string, fallback: T, modes: readonly T[], previouslySaved?: () => T | undefined) {
  const [value, setValue] = useState<T>(() => readSceneMode(key, fallback, modes, previouslySaved));
  useEffect(() => {
    try { localStorage.setItem(key, value); } catch { /* Keep scene controls usable when storage is unavailable. */ }
  }, [key, value]);
  return [value, setValue] as const;
}

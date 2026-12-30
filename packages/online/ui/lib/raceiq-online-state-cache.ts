import type { OnlineState } from "@raceiq/online/contracts";
import { isOnlineState } from "./raceiq-online";

const ONLINE_STATE_CACHE_KEY = "raceiq-online-state-v1";

export function readOnlineStateCache(): OnlineState | undefined {
  try {
    const raw = localStorage.getItem(ONLINE_STATE_CACHE_KEY);
    if (!raw) return undefined;
    const value: unknown = JSON.parse(raw);
    if (!isOnlineState(value)) {
      localStorage.removeItem(ONLINE_STATE_CACHE_KEY);
      return undefined;
    }
    return value;
  } catch {
    try { localStorage.removeItem(ONLINE_STATE_CACHE_KEY); } catch { /* storage unavailable */ }
    return undefined;
  }
}

export function writeOnlineStateCache(state: OnlineState): void {
  try {
    // The email is private to the driver, so it never stays behind in the browser.
    const stored = state.identity ? { ...state, identity: { ...state.identity, email: null } } : state;
    if (isOnlineState(stored)) localStorage.setItem(ONLINE_STATE_CACHE_KEY, JSON.stringify(stored));
  } catch { /* display cache is optional */ }
}

export function clearOnlineStateCache(): void {
  try { localStorage.removeItem(ONLINE_STATE_CACHE_KEY); } catch { /* storage unavailable */ }
}

import type { useLiveEngineerStore } from "@raceiq/live-engineer/ui";

/** The server signal covers callouts played in another window; the rest covers audio played in this one. */
export function isCalloutActive(state: ReturnType<typeof useLiveEngineerStore.getState>): boolean {
  return state.calloutActive || state.playback === "playing" || state.testLinePlaying || !!state.voiceCurrent?.chained;
}

import { createContext, useContext, type ReactNode } from "react";
import type { CornerAction, CornerActionTarget, DistanceRange, TurnIdentity } from "@raceiq/lap-replay-contracts";

export type CornerFocusActive = {
  action: CornerAction;
  ranges: readonly DistanceRange[];
  rangesBySide: { a: readonly DistanceRange[]; b: readonly DistanceRange[] };
  primary: "a" | "b";
};

/**
 * Last requested focus. Whether the map/chart band survives after the exit is
 * P3 and stays outside this controller; Esc pause/clear behaviour is P2.
 */

export type CornerFocusController = {
  focus: (action: CornerAction, options: { loop: boolean }) => boolean;
  clear: () => void;
  /** Last requested focus; retained after the exit (P3). */
  active: CornerFocusActive | null;
  /** True only while the focused range is being followed. */
  running: boolean;
  /** Turns of the loaded track; text naming one of them can link to it. */
  turns: readonly TurnIdentity[];
  /** Laps a turn named in text plays: both when two are loaded. */
  target: CornerActionTarget;
  /** False for the inert controller used outside a replay surface. */
  enabled: boolean;
};

const CornerFocusContext = createContext<CornerFocusController | null>(null);
const noopFocus = () => false;
const noopClear = () => undefined;
const NO_TURNS: readonly TurnIdentity[] = [];
const NOOP_CONTROLLER: CornerFocusController = { focus: noopFocus, clear: noopClear, active: null, running: false, turns: NO_TURNS, target: "solo", enabled: false };

/** Safe outside a replay surface: inline references stay inert, never throw. */
export function useCornerFocusController(): CornerFocusController {
  return useContext(CornerFocusContext) ?? NOOP_CONTROLLER;
}

export function CornerFocusProvider({ value, children }: { value: CornerFocusController; children: ReactNode }) {
  return <CornerFocusContext.Provider value={value}>{children}</CornerFocusContext.Provider>;
}

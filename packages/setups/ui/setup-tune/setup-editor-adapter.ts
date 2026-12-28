import type { SetupContentRow } from "@raceiq/shared/racing/setups/content";
import type { SetupPart } from "./setup-parts";

export interface SetupEditorRow {
  label: () => string;
  /** One knob, a front/rear pair, or FL/FR/RL/RR. */
  knobs: readonly string[];
  parts: readonly (readonly SetupPart[])[];
  help: () => string;
}

export interface SetupEditorGroup {
  title: () => string;
  rows: readonly SetupEditorRow[];
}

/** Where the 3D car comes from: the player's own game install, or the bundled body. */
export type SetupCarSource =
  | { kind: "installed"; url: (carId: string) => string }
  | { kind: "generic" };

/** Everything the shared setup editor needs to know about one game. */
export interface SetupEditorAdapter {
  groups: readonly SetupEditorGroup[];
  /** Setting picked when the editor opens; the first one when absent. */
  initialKnob?: string;
  /** Value as the player reads it, including its unit. */
  formatValue(row: SetupContentRow, value: unknown): string;
  /** Shorter value for the narrow front/rear columns; the full one stays in the tooltip and detail panel. */
  formatNarrowValue?(row: SetupContentRow, value: unknown): string;
  carSource: SetupCarSource;
}

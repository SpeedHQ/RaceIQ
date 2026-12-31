import type { SetupCarSource } from "./setup-editor-adapter";

/** Car region a setting acts on; the stage decides how to draw it. */
export type SetupPart = "wheelFL" | "wheelFR" | "wheelRL" | "wheelRR" | "frontAxle" | "rearAxle" | "frontWing" | "rearWing" | "frontFloor" | "rearFloor" | "cockpit" | "fuel";

export interface SetupStageProps {
  carId: string | null;
  carSource: SetupCarSource;
  parts: readonly SetupPart[];
  /** Gets a drawing of just the highlighted part. */
  partCanvas?: HTMLCanvasElement | null;
}

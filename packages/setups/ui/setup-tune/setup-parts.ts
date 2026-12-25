import { m } from "@raceiq/client-platform/messages";

/** Car region a setting acts on; the stage decides how to draw it. */
export type SetupPart = "wheelFL" | "wheelFR" | "wheelRL" | "wheelRR" | "frontAxle" | "rearAxle" | "frontWing" | "rearWing" | "frontFloor" | "rearFloor" | "cockpit" | "fuel";

export interface SetupStageProps {
  carId: string | null;
  parts: readonly SetupPart[];
  /** Gets a drawing of just the highlighted part. */
  partCanvas?: HTMLCanvasElement | null;
}

export interface SetupEditorRow {
  label: () => string;
  /** One knob, a front/rear pair, or FL/FR/RL/RR. */
  knobs: readonly string[];
  parts: readonly (readonly SetupPart[])[];
  help: () => string;
}

const AXLES = [["wheelFL", "wheelFR"], ["wheelRL", "wheelRR"]] as const;
const WHEELS = [["wheelFL"], ["wheelFR"], ["wheelRL"], ["wheelRR"]] as const;
const ARMS = [["frontAxle"], ["rearAxle"]] as const;

export const SETUP_EDITOR_GROUPS: readonly { title: () => string; rows: readonly SetupEditorRow[] }[] = [
  {
    title: m.setup_editor_group_aero,
    rows: [
      { label: m.setup_editor_knob_wing, knobs: ["frontWing", "rearWing"], parts: [["frontWing"], ["rearWing"]], help: m.setup_editor_help_wing },
      { label: m.setup_editor_knob_ride_height, knobs: ["frontRideHeight", "rearRideHeight"], parts: [["frontFloor"], ["rearFloor"]], help: m.setup_editor_help_ride_height },
    ],
  },
  {
    title: m.setup_editor_group_tyres,
    rows: [
      { label: m.setup_editor_knob_pressure, knobs: ["frontLeftTyrePressure", "frontRightTyrePressure", "rearLeftTyrePressure", "rearRightTyrePressure"], parts: WHEELS, help: m.setup_editor_help_pressure },
      { label: m.setup_editor_knob_camber, knobs: ["frontCamber", "rearCamber"], parts: AXLES, help: m.setup_editor_help_camber },
      { label: m.setup_editor_knob_toe, knobs: ["frontToe", "rearToe"], parts: AXLES, help: m.setup_editor_help_toe },
    ],
  },
  {
    title: m.setup_editor_group_suspension,
    rows: [
      { label: m.setup_editor_knob_wheel_rate, knobs: ["frontSpringRate", "rearSpringRate"], parts: ARMS, help: m.setup_editor_help_wheel_rate },
      { label: m.setup_editor_knob_arb, knobs: ["frontARB", "rearARB"], parts: ARMS, help: m.setup_editor_help_arb },
      { label: m.setup_editor_knob_slow_bump, knobs: ["frontLeftBump", "frontRightBump", "rearLeftBump", "rearRightBump"], parts: WHEELS, help: m.setup_editor_help_slow_bump },
      { label: m.setup_editor_knob_slow_rebound, knobs: ["frontRebound", "rearRebound"], parts: ARMS, help: m.setup_editor_help_slow_rebound },
    ],
  },
  {
    title: m.setup_editor_group_brakes_drive,
    rows: [
      { label: m.setup_editor_knob_brake_bias, knobs: ["brakeBias"], parts: [["wheelFL", "wheelFR"]], help: m.setup_editor_help_brake_bias },
      { label: m.setup_editor_knob_diff_preload, knobs: ["diffPreload"], parts: [["rearAxle"]], help: m.setup_editor_help_diff_preload },
      { label: m.setup_editor_knob_tc, knobs: ["tc"], parts: [["wheelRL", "wheelRR"]], help: m.setup_editor_help_tc },
      { label: m.setup_editor_knob_tc2, knobs: ["tc2"], parts: [["wheelRL", "wheelRR"]], help: m.setup_editor_help_tc2 },
      { label: m.setup_editor_knob_abs, knobs: ["abs"], parts: [["wheelFL", "wheelFR", "wheelRL", "wheelRR"]], help: m.setup_editor_help_abs },
      { label: m.setup_editor_knob_engine_map, knobs: ["engineMap"], parts: [["wheelRL", "wheelRR"]], help: m.setup_editor_help_engine_map },
      { label: m.setup_editor_knob_steer_ratio, knobs: ["steerRatio"], parts: [["cockpit"]], help: m.setup_editor_help_steer_ratio },
      { label: m.setup_editor_knob_fuel, knobs: ["fuel"], parts: [["fuel"]], help: m.setup_editor_help_fuel },
    ],
  },
];

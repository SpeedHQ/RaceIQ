import { getSvmFieldAccess } from "@raceiq/game-lmu-metadata/setups/capabilities";
import { LMU_SETUP_PAGES, thirdKeyFor } from "@raceiq/game-lmu-metadata/setups/fields";
import type { SvmDocument, SvmSetting } from "@raceiq/game-lmu-metadata/setups/svm";
import type { SetupContentRow, SetupContentSection } from "@raceiq/shared/racing/setups/content";
import { m } from "@raceiq/client-platform/messages";
import type { SetupEditorAdapter, SetupEditorGroup } from "../setup-tune/setup-editor-adapter";
import type { SetupPart } from "../setup-tune/setup-parts";
import { lmuLockedReason, lmuPageName, lmuSettingName } from "./lmu-setup-labels";

const corners = (key: string) => ["FRONTLEFT", "FRONTRIGHT", "REARLEFT", "REARRIGHT"].map((corner) => `${corner}.${key}Setting`);

const WHEELS: readonly (readonly SetupPart[])[] = [["wheelFL"], ["wheelFR"], ["wheelRL"], ["wheelRR"]];
const FLOORS: readonly (readonly SetupPart[])[] = [["frontFloor"], ["frontFloor"], ["rearFloor"], ["rearFloor"]];
const CORNER_ARMS: readonly (readonly SetupPart[])[] = [["frontAxle"], ["frontAxle"], ["rearAxle"], ["rearAxle"]];
const AXLE_ARMS: readonly (readonly SetupPart[])[] = [["frontAxle"], ["rearAxle"]];
const AXLE_WHEELS: readonly (readonly SetupPart[])[] = [["wheelFL", "wheelFR"], ["wheelRL", "wheelRR"]];
const FRONT_WHEELS: readonly SetupPart[] = ["wheelFL", "wheelFR"];
const REAR_WHEELS: readonly SetupPart[] = ["wheelRL", "wheelRR"];
const ALL_WHEELS: readonly SetupPart[] = [...FRONT_WHEELS, ...REAR_WHEELS];

const help = {
  dampers: m.lmu_guide_content_reference_parameters_dampers_does,
  brakePressure: m.lmu_guide_content_reference_parameters_brakePressure_does,
  brakeDucts: m.lmu_guide_content_reference_parameters_brakeDucts_does,
  brakeMigration: m.lmu_guide_content_reference_parameters_brakeMigration_does,
  diffPower: m.lmu_guide_content_reference_parameters_diffPower_does,
  diffCoast: m.lmu_guide_content_reference_parameters_diffCoast_does,
  frontDiff: m.lmu_guide_content_reference_parameters_frontDiff_does,
  electronics: m.lmu_guide_content_reference_parameters_electronics_does,
  virtualEnergy: m.lmu_guide_content_reference_parameters_virtualEnergy_does,
  fuelRatio: m.lmu_guide_content_reference_parameters_fuelRatio_does,
};

const LMU_GROUPS: readonly SetupEditorGroup[] = [
  {
    title: m.setup_editor_group_aero,
    rows: [
      { label: m.setup_editor_knob_wing, knobs: ["FRONTWING.FWSetting", "REARWING.RWSetting"], parts: [["frontWing"], ["rearWing"]], help: m.setup_editor_help_wing },
      { label: m.lmu_setup_field_ride_height, knobs: corners("RideHeight"), parts: FLOORS, help: m.setup_editor_help_ride_height },
    ],
  },
  {
    title: m.setup_editor_group_tyres,
    rows: [
      { label: m.lmu_setup_field_pressure, knobs: corners("Pressure"), parts: WHEELS, help: m.setup_editor_help_pressure },
      { label: m.lmu_setup_field_camber, knobs: corners("Camber"), parts: WHEELS, help: m.setup_editor_help_camber },
      { label: m.lmu_setup_field_front_toe, knobs: ["SUSPENSION.FrontToeInSetting", "SUSPENSION.RearToeInSetting"], parts: AXLE_WHEELS, help: m.setup_editor_help_toe },
    ],
  },
  {
    title: m.setup_editor_group_suspension,
    rows: [
      { label: m.lmu_setup_field_spring, knobs: corners("Spring"), parts: CORNER_ARMS, help: m.setup_editor_help_wheel_rate },
      { label: m.lmu_setup_field_front_arb, knobs: ["SUSPENSION.FrontAntiSwaySetting", "SUSPENSION.RearAntiSwaySetting"], parts: AXLE_ARMS, help: m.setup_editor_help_arb },
      { label: m.lmu_setup_field_slow_bump, knobs: corners("SlowBump"), parts: WHEELS, help: m.setup_editor_help_slow_bump },
      { label: m.lmu_setup_field_slow_rebound, knobs: corners("SlowRebound"), parts: WHEELS, help: m.setup_editor_help_slow_rebound },
      { label: m.lmu_setup_field_fast_bump, knobs: corners("FastBump"), parts: WHEELS, help: help.dampers },
      { label: m.lmu_setup_field_fast_rebound, knobs: corners("FastRebound"), parts: WHEELS, help: help.dampers },
    ],
  },
  {
    title: m.setup_editor_group_brakes_drive,
    rows: [
      { label: m.lmu_setup_field_controls_rear_brake, knobs: ["CONTROLS.RearBrakeSetting"], parts: [FRONT_WHEELS], help: m.setup_editor_help_brake_bias },
      { label: m.lmu_setup_field_brake_migration, knobs: ["CONTROLS.BrakeMigrationSetting"], parts: [FRONT_WHEELS], help: help.brakeMigration },
      { label: m.lmu_setup_field_brake_pressure, knobs: ["CONTROLS.BrakePressureSetting"], parts: [ALL_WHEELS], help: help.brakePressure },
      { label: m.lmu_setup_field_front_brake_duct, knobs: ["BODYAERO.BrakeDuctSetting"], parts: [FRONT_WHEELS], help: help.brakeDucts },
      { label: m.lmu_setup_field_rear_brake_duct, knobs: ["BODYAERO.BrakeDuctRearSetting"], parts: [REAR_WHEELS], help: help.brakeDucts },
      { label: m.setup_editor_knob_abs, knobs: ["CONTROLS.AntilockBrakeSystemMapSetting"], parts: [ALL_WHEELS], help: m.setup_editor_help_abs },
      { label: m.lmu_setup_field_controls_traction_control, knobs: ["CONTROLS.TractionControlMapSetting"], parts: [REAR_WHEELS], help: m.setup_editor_help_tc },
      { label: m.lmu_setup_field_controls_tc_power_cut, knobs: ["CONTROLS.TCPowerCutMapSetting"], parts: [REAR_WHEELS], help: help.electronics },
      { label: m.lmu_setup_field_controls_tc_slip_angle, knobs: ["CONTROLS.TCSlipAngleMapSetting"], parts: [REAR_WHEELS], help: help.electronics },
      { label: m.setup_editor_knob_diff_preload, knobs: ["DRIVELINE.DiffPreloadSetting"], parts: [["rearAxle"]], help: m.setup_editor_help_diff_preload },
      { label: m.lmu_setup_field_diff_power, knobs: ["DRIVELINE.DiffPowerSetting"], parts: [["rearAxle"]], help: help.diffPower },
      { label: m.lmu_setup_field_diff_coast, knobs: ["DRIVELINE.DiffCoastSetting"], parts: [["rearAxle"]], help: help.diffCoast },
      { label: m.lmu_setup_field_front_diff_preload, knobs: ["DRIVELINE.FrontDiffPreloadSetting"], parts: [["frontAxle"]], help: help.frontDiff },
      { label: m.lmu_setup_field_front_diff_power, knobs: ["DRIVELINE.FrontDiffPowerSetting"], parts: [["frontAxle"]], help: help.frontDiff },
      { label: m.lmu_setup_field_front_diff_coast, knobs: ["DRIVELINE.FrontDiffCoastSetting"], parts: [["frontAxle"]], help: help.frontDiff },
      { label: m.lmu_setup_field_engine_mixture, knobs: ["ENGINE.EngineMixtureSetting"], parts: [REAR_WHEELS], help: m.setup_editor_help_engine_map },
      { label: m.lmu_setup_field_steer_lock, knobs: ["CONTROLS.SteerLockSetting"], parts: [["cockpit"]], help: m.setup_editor_help_steer_ratio },
      { label: m.lmu_setup_field_general_virtual_energy, knobs: ["GENERAL.VirtualEnergySetting"], parts: [["fuel"]], help: help.virtualEnergy },
      { label: m.lmu_setup_field_general_fuel, knobs: ["GENERAL.FuelSetting"], parts: [["fuel"]], help: help.fuelRatio },
    ],
  },
];

const movedClick = (click: number, moved: number) => `${click} (${moved > 0 ? "+" : ""}${moved})`;

/** The label in the file describes the click the game last wrote. RaceIQ marks later edits, and their physical value stays unknown until the game reads the file. */
export function lmuSettingValue({ index, display, markerDelta }: Pick<SvmSetting, "index" | "display" | "markerDelta">): string {
  return markerDelta !== 0 ? movedClick(index, markerDelta) : display || m.lmu_setup_no_display();
}

/** The file's own label only describes the click it was saved with, so a changed value shows its click and the distance moved. */
function formatClicks(row: SetupContentRow, value: unknown): string {
  if (typeof value !== "number") return "\u2014";
  if (row.num === undefined || value === row.num) return row.value;
  return movedClick(value, value - row.num);
}

/** The label's leading number, or the signed click change once edited. */
function formatNarrowClicks(row: SetupContentRow, value: unknown): string {
  if (typeof value !== "number") return "\u2014";
  if (row.num === undefined || value === row.num) return row.value.match(/^\d+ \(([+-]\d+)\)$/)?.[1] ?? row.value.match(/^[+-]?\d+(?:\.\d+)?/)?.[0] ?? row.value;
  const moved = value - row.num;
  return `${moved > 0 ? "+" : ""}${moved}`;
}

export const lmuSetupEditorAdapter: SetupEditorAdapter = {
  groups: LMU_GROUPS,
  initialKnob: "REARWING.RWSetting",
  formatValue: formatClicks,
  formatNarrowValue: formatNarrowClicks,
  carSource: { kind: "generic" },
};

function pageSettingIds(page: (typeof LMU_SETUP_PAGES)[number]): string[] {
  return page.groups.flatMap((group) => group.fields.flatMap(([section, key]) => {
    const third = group.third ? thirdKeyFor(section, key) : null;
    return [
      `${section}.${key}`,
      ...(group.lr ? [`${section.replace(/LEFT$/, "RIGHT")}.${key}`] : []),
      ...(third ? [third.join(".")] : []),
    ];
  }));
}

/** An LMU setup file as setup rows: one section per garage page, each setting once, with its click index as the number. */
export function lmuSetupSections(document: SvmDocument, { lockedReasons = false } = {}): SetupContentSection[] {
  const seen = new Set<string>();
  return LMU_SETUP_PAGES.flatMap((page) => {
    const rows = pageSettingIds(page).flatMap((id): SetupContentRow[] => {
      const setting = document.settings.get(id);
      if (!setting || seen.has(id)) return [];
      seen.add(id);
      const label = lmuSettingName(id);
      const value = lmuSettingValue(setting);
      const access = getSvmFieldAccess(document, id);
      if (!access.editable) return [{ label, value: lockedReasons ? `${value}: ${lmuLockedReason(access.reason)}` : value, fixed: true }];
      return [{ label, value, num: setting.index, knob: id, min: 0, step: 1 }];
    });
    return rows.length ? [{ title: lmuPageName(page.id), rows }] : [];
  });
}

import { getSvmFieldDescriptor } from "@raceiq/game-lmu-metadata/setups/fields";
import { m } from "@raceiq/client-platform/messages";

const FIELD_LABELS: Record<string, () => string> = {
  VirtualEnergy: m.lmu_setup_field_general_virtual_energy,
  Fuel: m.lmu_setup_field_general_fuel,
  FuelCapacity: m.lmu_setup_field_general_fuel_capacity,
  RearBrake: m.lmu_setup_field_controls_rear_brake,
  AntilockBrakeSystemMap: m.lmu_setup_field_controls_abs,
  TractionControlMap: m.lmu_setup_field_controls_traction_control,
  TCPowerCutMap: m.lmu_setup_field_controls_tc_power_cut,
  TCSlipAngleMap: m.lmu_setup_field_controls_tc_slip_angle,
  BrakeMigration: m.lmu_setup_field_brake_migration,
  BrakePressure: m.lmu_setup_field_brake_pressure,
  SteerLock: m.lmu_setup_field_steer_lock,
  RW: m.lmu_setup_field_rearwing,
  FW: m.lmu_setup_field_front_wing,
  RevLimit: m.lmu_setup_field_engine_rev_limit,
  EngineMixture: m.lmu_setup_field_engine_mixture,
  RegenerationMap: m.lmu_setup_field_regeneration,
  ElectricMotorMap: m.lmu_setup_field_electric_motor,
  WaterRadiator: m.lmu_setup_field_water_radiator,
  OilRadiator: m.lmu_setup_field_oil_radiator,
  BrakeDuct: m.lmu_setup_field_front_brake_duct,
  BrakeDuctRear: m.lmu_setup_field_rear_brake_duct,
  DiffPower: m.lmu_setup_field_diff_power,
  DiffCoast: m.lmu_setup_field_diff_coast,
  DiffPreload: m.lmu_setup_field_diff_preload,
  FrontDiffPower: m.lmu_setup_field_front_diff_power,
  FrontDiffCoast: m.lmu_setup_field_front_diff_coast,
  FrontDiffPreload: m.lmu_setup_field_front_diff_preload,
  RatioSet: m.lmu_setup_field_ratio_set,
  Compound: m.lmu_setup_field_compound,
  Pressure: m.lmu_setup_field_pressure,
  Camber: m.lmu_setup_field_camber,
  Spring: m.lmu_setup_field_spring,
  Packer: m.lmu_setup_field_packer,
  RideHeight: m.lmu_setup_field_ride_height,
  SlowBump: m.lmu_setup_field_slow_bump,
  SlowRebound: m.lmu_setup_field_slow_rebound,
  FastBump: m.lmu_setup_field_fast_bump,
  FastRebound: m.lmu_setup_field_fast_rebound,
  ToeIn: m.lmu_setup_field_front_toe,
  AntiSway: m.lmu_setup_field_front_arb,
};

const CORNER_NAMES: Record<string, (input: { setting: string }) => string> = {
  FRONTLEFT: m.setup_editor_name_front_left,
  FRONTRIGHT: m.setup_editor_name_front_right,
  REARLEFT: m.setup_editor_name_rear_left,
  REARRIGHT: m.setup_editor_name_rear_right,
};

const PAGE_LABELS: Record<string, () => string> = {
  basic: m.lmu_setup_page_basic,
  powertrain: m.lmu_setup_page_powertrain,
  wheels: m.lmu_setup_page_wheels,
  suspension: m.lmu_setup_page_suspension,
  dampers: m.lmu_setup_page_dampers,
  chassis: m.lmu_setup_page_chassis,
};

/** The setting's name in LMU, with the corner or axle it belongs to. */
export function lmuSettingName(id: string): string {
  const [section = "", key = ""] = id.split(".");
  const name = key.replace(/Setting$/, "");
  const fallback = getSvmFieldDescriptor(id)?.label ?? id;
  const corner = CORNER_NAMES[section];
  if (corner) return corner({ setting: FIELD_LABELS[name]?.() ?? fallback });
  const axle = section === "SUSPENSION" ? /^(Front|Rear)(3rd)?(.+)$/.exec(name) : null;
  if (!axle) return FIELD_LABELS[name]?.() ?? fallback;
  const label = FIELD_LABELS[axle[3]!]?.() ?? fallback;
  const setting = axle[2] ? `${label} (${m.lmu_setup_field_third()})` : label;
  return axle[1] === "Front" ? m.setup_editor_name_front({ setting }) : m.setup_editor_name_rear({ setting });
}

export function lmuPageName(pageId: string): string {
  return PAGE_LABELS[pageId]?.() ?? pageId;
}

const LOCKED_REASONS: Record<string, () => string> = {
  "Field is not a mapped setting": m.lmu_setup_reason_unmapped,
  "Fuel carried is derived": m.lmu_setup_reason_derived,
  "Field has no display label": m.lmu_setup_reason_no_label,
  "Field is fixed or unavailable": m.lmu_setup_reason_fixed,
  "Front-drive capability is unknown": m.lmu_setup_reason_frontdrive_unknown,
  "Field requires front-wheel drive": m.lmu_setup_reason_frontdrive_required,
  "Hybrid capability is unknown": m.lmu_setup_reason_hybrid_unknown,
  "Field requires hybrid capability": m.lmu_setup_reason_hybrid_required,
};

export function lmuLockedReason(reason: string | null): string {
  return reason ? (LOCKED_REASONS[reason]?.() ?? reason) : m.lmu_setup_reason_fixed();
}

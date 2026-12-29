import { m } from "@raceiq/client-platform/messages";
import type { TuneSettings } from "@raceiq/shared/racing/tuning/types";
import { withRows } from "../browser/setting-groups";
import type { SetupSetting, SetupSettingGroup } from "../browser/types";
import { unitLabel } from "../form/units";

/** Community tunes ship partial settings, so a missing value leaves its row out. */
function setting(label: string, value: number | null | undefined, decimals: number | null, unit?: string): SetupSetting[] {
  return value == null ? [] : [{ label, value: decimals === null ? String(value) : value.toFixed(decimals), ...(unit ? { unit } : {}) }];
}

function withSuffix(label: string, value: number | null | undefined, decimals: number | null, suffix: string): SetupSetting[] {
  return setting(label, value, decimals).map((row) => ({ ...row, value: `${row.value}${suffix}` }));
}

const degrees = (label: string, value: number | null | undefined) => withSuffix(label, value, 1, "\u00b0");
const percent = (label: string, value: number | null | undefined) => withSuffix(label, value, null, "%");

/** Setups name no pressure unit. Forza allows 1 to 3.8 bar or 15 to 55 psi, so the value itself tells them apart. */
const pressure = (label: string, value: number | null | undefined) => setting(label, value, 2, unitLabel("tires", (value ?? 0) < 10));

/** Other Forza values are stored in the unit system they were entered in, which the springs and aero units name. */
export function forzaSettingGroups({ tires, gearing, alignment, antiRollBars, springs, damping, aero, differential, brakes }: Partial<TuneSettings>): SetupSettingGroup[] {
  const isMetric = springs?.unit !== "lb/in" && aero?.unit !== "lb";
  const springUnit = springs?.unit ?? unitLabel("springs", isMetric);
  const heightUnit = unitLabel("height", isMetric);
  const aeroUnit = aero?.unit ?? unitLabel("aero", isMetric);
  return withRows([
    {
      title: m.tune_section_tires(),
      rows: [
        ...pressure(m.tune_field_front_pressure(), tires?.frontPressure),
        ...pressure(m.tune_field_rear_pressure(), tires?.rearPressure),
      ],
    },
    {
      title: m.tune_section_gearing(),
      rows: [
        ...setting(m.tune_field_final_drive(), gearing?.finalDrive, 2),
        ...(gearing?.ratios ?? []).flatMap((ratio, index) => setting(m.tune_gear_number({ number: index + 1 }), ratio, 2)),
        ...(gearing?.description ? [{ label: m.tune_field_notes(), value: gearing.description }] : []),
      ],
    },
    {
      title: m.tune_section_alignment(),
      rows: [
        ...degrees(m.tune_field_front_camber(), alignment?.frontCamber),
        ...degrees(m.tune_field_rear_camber(), alignment?.rearCamber),
        ...degrees(m.tune_field_front_toe(), alignment?.frontToe),
        ...degrees(m.tune_field_rear_toe(), alignment?.rearToe),
        ...degrees(m.tune_field_front_caster(), alignment?.frontCaster),
      ],
    },
    {
      title: m.tune_section_anti_roll_bars(),
      rows: [
        ...setting(m.tune_position_front(), antiRollBars?.front, 1),
        ...setting(m.tune_position_rear(), antiRollBars?.rear, 1),
      ],
    },
    {
      title: m.tune_section_springs(),
      rows: [
        ...setting(m.tune_field_front_rate(), springs?.frontRate, 1, springUnit),
        ...setting(m.tune_field_rear_rate(), springs?.rearRate, 1, springUnit),
        ...setting(m.tune_field_front_height(), springs?.frontHeight, 1, heightUnit),
        ...setting(m.tune_field_rear_height(), springs?.rearHeight, 1, heightUnit),
      ],
    },
    {
      title: m.tune_section_damping(),
      rows: [
        ...setting(m.tune_field_front_bump(), damping?.frontBump, 1),
        ...setting(m.tune_field_rear_bump(), damping?.rearBump, 1),
        ...setting(m.tune_field_front_rebound(), damping?.frontRebound, 1),
        ...setting(m.tune_field_rear_rebound(), damping?.rearRebound, 1),
      ],
    },
    {
      title: m.tune_section_aero(),
      rows: [
        ...setting(m.tune_field_front_downforce(), aero?.frontDownforce, null, aeroUnit),
        ...setting(m.tune_field_rear_downforce(), aero?.rearDownforce, null, aeroUnit),
      ],
    },
    {
      title: m.tune_section_differential(),
      rows: [
        ...percent(m.tune_field_rear_accel(), differential?.rearAccel),
        ...percent(m.tune_field_rear_decel(), differential?.rearDecel),
        ...percent(m.tune_field_front_accel(), differential?.frontAccel),
        ...percent(m.tune_field_front_decel(), differential?.frontDecel),
        ...percent(m.tune_field_center_differential(), differential?.center),
      ],
    },
    {
      title: m.tune_section_brakes(),
      rows: [
        ...percent(m.tune_field_brake_balance(), brakes?.balance),
        ...percent(m.tune_field_brake_pressure(), brakes?.pressure),
      ],
    },
  ]);
}

import { m } from "@/paraglide/messages";
import type { TuneSettings } from "../../data/tune-catalog";
import { type ConvCategory, fromDisplay, toDisplay } from "./form/units";
import { GearRatioChart } from "./GearRatioChart";

type Row = [string, string];

/** Build a row only when the value is present; community tunes ship partial settings. */
function row(label: string, value: number | null | undefined, render: (v: number) => string): Row | null {
  return value == null ? null : [label, render(value)];
}

function rows(...items: (Row | null)[]): Row[] {
  return items.filter((r): r is Row => r != null);
}

export function TuneSettingsPanel({ settings, unit = "metric", storedUnit }: { settings: TuneSettings; unit?: "metric" | "imperial"; storedUnit?: "metric" | "imperial" }) {
  const ratios = settings.gearing?.ratios ?? [];
  const userImperial = unit === "imperial";
  const storedOverride = storedUnit === "imperial" || storedUnit === "metric" ? storedUnit === "imperial" : null;
  const springStoredImperial = storedOverride ?? settings.springs?.unit === "lb/in";
  const aeroStoredImperial = storedOverride ?? settings.aero?.unit === "lb";
  // Tires have no stored unit; use the tune's unit system (stored override or springs/aero signal).
  const tireStoredImperial = storedOverride ?? (springStoredImperial || aeroStoredImperial);
  const display = (value: number, cat: ConvCategory, storedImperial: boolean): number => {
    if (storedImperial === userImperial) return value;
    return storedImperial ? fromDisplay(value, cat, false) : toDisplay(value, cat, false);
  };
  const tireUnit = userImperial ? "psi" : "bar";
  const springUnit = userImperial ? "lb/in" : "kgf/mm";
  const heightUnit = userImperial ? "in" : "cm";
  const aeroUnit = userImperial ? "lb" : "kgf";

  const sectionTitles: Record<string, string> = {
    tires: m.tune_section_tires(),
    gearing: m.tune_section_gearing(),
    alignment: m.tune_section_alignment(),
    antiRollBars: m.tune_section_anti_roll_bars(),
    springs: m.tune_section_springs(),
    damping: m.tune_section_damping(),
    aero: m.tune_section_aero(),
    differential: m.tune_section_differential(),
    brakes: m.tune_section_brakes(),
  };

  const sections: { key: string; title: string; rows: Row[] }[] = [
    {
      key: "tires",
      title: sectionTitles.tires,
      rows: rows(
        row(m.tune_field_front_pressure(), settings.tires?.frontPressure, (v) => `${display(v, "tires", tireStoredImperial).toFixed(2)} ${tireUnit}`),
        row(m.tune_field_rear_pressure(), settings.tires?.rearPressure, (v) => `${display(v, "tires", tireStoredImperial).toFixed(2)} ${tireUnit}`),
      ),
    },
    {
      key: "gearing",
      title: sectionTitles.gearing,
      rows: [
        ...rows(row(m.tune_field_final_drive(), settings.gearing?.finalDrive, (v) => v.toFixed(2))),
        ...ratios.map((ratio, index) => [m.tune_gear_number({ number: index + 1 }), ratio.toFixed(2)] as Row),
        ...(settings.gearing?.description ? [[m.tune_field_notes(), settings.gearing.description] as Row] : []),
      ],
    },
    {
      key: "alignment",
      title: sectionTitles.alignment,
      rows: rows(
        row(m.tune_field_front_camber(), settings.alignment?.frontCamber, (v) => `${v.toFixed(1)}°`),
        row(m.tune_field_rear_camber(), settings.alignment?.rearCamber, (v) => `${v.toFixed(1)}°`),
        row(m.tune_field_front_toe(), settings.alignment?.frontToe, (v) => `${v.toFixed(1)}°`),
        row(m.tune_field_rear_toe(), settings.alignment?.rearToe, (v) => `${v.toFixed(1)}°`),
        row(m.tune_field_front_caster(), settings.alignment?.frontCaster, (v) => `${v.toFixed(1)}°`),
      ),
    },
    {
      key: "antiRollBars",
      title: sectionTitles.antiRollBars,
      rows: rows(
        row(m.tune_position_front(), settings.antiRollBars?.front, (v) => v.toFixed(1)),
        row(m.tune_position_rear(), settings.antiRollBars?.rear, (v) => v.toFixed(1)),
      ),
    },
    {
      key: "springs",
      title: sectionTitles.springs,
      rows: rows(
        row(m.tune_field_front_rate(), settings.springs?.frontRate, (v) => `${display(v, "springs", springStoredImperial).toFixed(1)} ${springUnit}`),
        row(m.tune_field_rear_rate(), settings.springs?.rearRate, (v) => `${display(v, "springs", springStoredImperial).toFixed(1)} ${springUnit}`),
        row(m.tune_field_front_height(), settings.springs?.frontHeight, (v) => `${display(v, "height", springStoredImperial).toFixed(1)} ${heightUnit}`),
        row(m.tune_field_rear_height(), settings.springs?.rearHeight, (v) => `${display(v, "height", springStoredImperial).toFixed(1)} ${heightUnit}`),
      ),
    },
    {
      key: "damping",
      title: sectionTitles.damping,
      rows: rows(
        row(m.tune_field_front_bump(), settings.damping?.frontBump, (v) => v.toFixed(1)),
        row(m.tune_field_rear_bump(), settings.damping?.rearBump, (v) => v.toFixed(1)),
        row(m.tune_field_front_rebound(), settings.damping?.frontRebound, (v) => v.toFixed(1)),
        row(m.tune_field_rear_rebound(), settings.damping?.rearRebound, (v) => v.toFixed(1)),
      ),
    },
    {
      key: "aero",
      title: sectionTitles.aero,
      rows: rows(
        row(m.tune_field_front_downforce(), settings.aero?.frontDownforce, (v) => `${display(v, "aero", aeroStoredImperial)} ${aeroUnit}`),
        row(m.tune_field_rear_downforce(), settings.aero?.rearDownforce, (v) => `${display(v, "aero", aeroStoredImperial)} ${aeroUnit}`),
      ),
    },
    {
      key: "differential",
      title: sectionTitles.differential,
      rows: rows(
        row(m.tune_field_rear_accel(), settings.differential?.rearAccel, (v) => `${v}%`),
        row(m.tune_field_rear_decel(), settings.differential?.rearDecel, (v) => `${v}%`),
        row(m.tune_field_front_accel(), settings.differential?.frontAccel, (v) => `${v}%`),
        row(m.tune_field_front_decel(), settings.differential?.frontDecel, (v) => `${v}%`),
        row(m.tune_field_center_differential(), settings.differential?.center, (v) => `${v}%`),
      ),
    },
    {
      key: "brakes",
      title: sectionTitles.brakes,
      rows: rows(
        row(m.tune_field_brake_balance(), settings.brakes?.balance, (v) => `${v}%`),
        row(m.tune_field_brake_pressure(), settings.brakes?.pressure, (v) => `${v}%`),
      ),
    },
  ];

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
      {sections
        .filter((section) => section.rows.length > 0)
        .map((section) => (
          <div key={section.key} className="rounded-lg bg-app-bg/85 p-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-app-accent mb-2">{section.title}</h4>
            <div className="space-y-0">
              {section.rows.map(([label, value]) => (
                <div key={label} className="flex justify-between text-xs gap-2">
                  <span className="text-app-text-muted whitespace-nowrap">{label}</span>
                  <span className="text-app-text font-mono whitespace-nowrap" style={label === m.tune_field_notes() ? { whiteSpace: "normal", textAlign: "right" } : undefined}>
                    {value}
                  </span>
                </div>
              ))}
            </div>
            {section.key === "gearing" && ratios.length > 0 && settings.gearing?.finalDrive != null && (
              <div className="mt-2 pt-2 border-t border-app-border/60">
                <GearRatioChart ratios={ratios} finalDrive={settings.gearing.finalDrive} topSpeedKph={settings.gearing?.topSpeedKph} speedUnit={userImperial ? "mph" : "km/h"} />
              </div>
            )}
          </div>
        ))}
    </div>
  );
}

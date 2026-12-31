import type { TuneSettings } from "@raceiq/shared/racing/tuning/types";

const REQUIRED_SECTIONS = ["tires", "gearing", "alignment", "antiRollBars", "springs", "damping", "aero", "differential", "brakes"] as const;

export function normalizeImportedSettings(settings: TuneSettings, unitSystem: unknown): TuneSettings {
  for (const key of REQUIRED_SECTIONS) {
    if (!settings[key]) throw new Error(`Missing section: ${key}`);
  }
  return {
    ...settings,
    springs: { ...settings.springs, ...(unitSystem === "imperial" ? { unit: "lb/in" } : unitSystem === "metric" ? { unit: "kgf/mm" } : {}) },
    aero: { ...settings.aero, ...(unitSystem === "imperial" ? { unit: "lb" } : unitSystem === "metric" ? { unit: "kgf" } : {}) },
  };
}

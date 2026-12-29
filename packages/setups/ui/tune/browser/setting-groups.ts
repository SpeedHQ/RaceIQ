import type { SetupContentRow, SetupContentSection } from "@raceiq/shared/racing/setups/content";
import { getSchemaForGame, readSetupField } from "@raceiq/shared/racing/setups/schema";
import type { SetupSetting, SetupSettingGroup } from "./types";

const NUMBER_WITH_UNIT = /^([+-]?\d+(?:\.\d+)?[%°]?)\s+(\p{L}[\p{L}/·²]*)$/u;

/** Splits "26.5 psi" so the unit can stand beside the setting's name. Anything else stays one text. */
export function displayedSetting(label: string, display: string): SetupSetting {
  const match = NUMBER_WITH_UNIT.exec(display.trim());
  return match ? { label, value: match[1]!, unit: match[2]! } : { label, value: display.trim() };
}

export function withRows(groups: SetupSettingGroup[]): SetupSettingGroup[] {
  return groups.filter(({ rows }) => rows.length > 0);
}

/** An ACC setup file as setting groups, one row per corner or axle. */
export function accSettingGroups(settings: unknown): SetupSettingGroup[] {
  return withRows(getSchemaForGame("acc").map((section) => ({
    title: section.label,
    rows: section.fields.flatMap((field): SetupSetting[] => {
      const value = readSetupField(settings, field);
      if (value == null) return [];
      if (!Array.isArray(value)) return [{ label: field.label, value: String(value) }];
      const positions: readonly string[] = field.cardinality.kind === "fixed" ? field.cardinality.ordering : [];
      return value.flatMap((entry, index) => {
        if (entry == null) return [];
        return [{ label: positions[index] ? `${field.label} (${positions[index]})` : field.label, value: String(entry) }];
      });
    }),
  })));
}

/** The setup's own value wins over the one in its source file, which stays as it was imported. */
function acEvoValue(row: SetupContentRow, settings: Record<string, unknown>, sourceKnobs: Record<string, number> | undefined): string {
  if (!row.knob) return row.value;
  const current = settings[row.knob];
  if (typeof current !== "number") return "";
  if (current === sourceKnobs?.[row.knob]) return row.value;
  return `${Number((current * (row.scale ?? 1)).toFixed(4))}${row.unit ?? ""}`;
}

export function acEvoSettingGroups(sections: readonly SetupContentSection[], settings: Record<string, unknown>, sourceKnobs?: Record<string, number>): SetupSettingGroup[] {
  return withRows(sections.map(({ title, rows }) => ({
    title,
    rows: rows.flatMap((row) => {
      const value = acEvoValue(row, settings, sourceKnobs);
      return value ? [displayedSetting(row.label, value)] : [];
    }),
  })));
}

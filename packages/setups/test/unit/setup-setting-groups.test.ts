import { describe, expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { accSettingGroups, acEvoSettingGroups, displayedSetting } from "../../ui/tune/browser/setting-groups";
import { outlineDrawing } from "../../ui/tune/browser/SetupTrackOutline";
import { forzaSettingGroups } from "../../ui/tune/fm23/forza-setting-groups";

describe("setting groups", () => {
  test.each([
    ["lb/in", "lb", 28.5, "psi", "in"],
    ["kgf/mm", "kgf", 28.5, "psi", "cm"],
    ["kgf/mm", "kgf", 1.95, "bar", "cm"],
  ])("Forza setup with %s springs, %s aero and a pressure of %d reads %s", (spring, aero, frontPressure, pressure, height) => {
    const groups = forzaSettingGroups({
      tires: { frontPressure, rearPressure: frontPressure },
      springs: { frontRate: 500, rearRate: 450, frontHeight: 5, rearHeight: 5, unit: spring },
      aero: { frontDownforce: 100, rearDownforce: 200, unit: aero },
    } as Parameters<typeof forzaSettingGroups>[0]);
    expect(groups.map(({ title }) => title)).toEqual([m.tune_section_tires(), m.tune_section_springs(), m.tune_section_aero()]);
    expect(groups[0]!.rows[0]).toEqual({ label: m.tune_field_front_pressure(), value: frontPressure.toFixed(2), unit: pressure });
    expect(groups[1]!.rows.map(({ unit }) => unit)).toEqual([spring, spring, height, height]);
  });

  test("a unit leaves the value only when a single number stands before it", () => {
    expect(displayedSetting("Pressure", "26.5 psi")).toEqual({ label: "Pressure", value: "26.5", unit: "psi" });
    expect(displayedSetting("Fuel", "100.0L (46.5 laps)")).toEqual({ label: "Fuel", value: "100.0L (46.5 laps)" });
    expect(displayedSetting("Wing", "8 (+1)")).toEqual({ label: "Wing", value: "8 (+1)" });
  });

  test("an ACC file gives one row per corner, and only for what it holds", () => {
    const rows = accSettingGroups({ basicSetup: { tyres: { tyrePressure: [50, 51, 52, 53] } } }).flatMap((group) => group.rows);
    expect(rows.map(({ value }) => value)).toEqual(["50", "51", "52", "53"]);
    expect(new Set(rows.map(({ label }) => label)).size).toBe(4);
    expect(accSettingGroups(null)).toEqual([]);
  });

  test("an edited AC Evo value replaces the one of the imported file", () => {
    const sections = [{ title: "Tyres", rows: [
      { label: "Kept", value: "26.5 psi", num: 26.5, unit: " psi", knob: "kept" },
      { label: "Edited", value: "26.5 psi", num: 26.5, unit: " psi", knob: "edited" },
      { label: "Removed", value: "26.5 psi", num: 26.5, unit: " psi", knob: "removed" },
    ] }];
    expect(acEvoSettingGroups(sections, { kept: 26.5, edited: 27 }, { kept: 26.5, edited: 26.5, removed: 26.5 })).toEqual([{ title: "Tyres", rows: [
      { label: "Kept", value: "26.5", unit: "psi" },
      { label: "Edited", value: "27", unit: "psi" },
    ] }]);
  });
});

test("a track outline keeps its proportions, and one point draws nothing", () => {
  expect(outlineDrawing([{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 50 }])).toEqual({ path: "M2.0 2.0L54.0 2.0L54.0 28.0", width: 56, height: 30 });
  expect(outlineDrawing([{ x: 1, z: 1 }])).toBeNull();
});

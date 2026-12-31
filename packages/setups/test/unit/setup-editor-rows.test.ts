import { describe, expect, test } from "bun:test";
import type { SetupContentRow } from "@raceiq/shared/racing/setups/content";
import { acEvoSetupEditorAdapter } from "../../ui/setup-tune/ac-evo-setup-editor-adapter";
import type { SetupEditorGroup } from "../../ui/setup-tune/setup-editor-adapter";
import { displayWithUnit, setupEditorRows, steppedValue } from "../../ui/setup-tune/setup-editor-rows";

const row = (knob: string, extra: Partial<SetupContentRow> = {}): SetupContentRow => ({ label: knob, value: "1", knob, ...extra });
const rowsOf = (rows: SetupContentRow[]) => setupEditorRows([{ title: "Section", rows }], acEvoSetupEditorAdapter.groups);

describe("setupEditorRows", () => {
  test("pairs front and rear, and keeps left and right corners on their own rows", () => {
    const { groups } = rowsOf(["frontRideHeight", "rearRideHeight", "frontLeftTyrePressure", "frontRightTyrePressure", "rearLeftTyrePressure", "rearRightTyrePressure"].map((knob) => row(knob)));
    const rows = groups.flatMap((group) => group.rows.map((entry) => entry.cells.map((cell) => [cell.knob, cell.column])));
    expect(rows).toEqual([
      [["frontRideHeight", "front"], ["rearRideHeight", "rear"]],
      [["frontLeftTyrePressure", "front"], ["rearLeftTyrePressure", "rear"]],
      [["frontRightTyrePressure", "front"], ["rearRightTyrePressure", "rear"]],
    ]);
  });

  test("gives a setting the full width when the car has only one end of it", () => {
    const { groups, fixed } = rowsOf([row("rearWing"), row("frontWing", { fixed: true })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.paired).toBe(false);
    expect(groups[0]!.rows[0]!.cells.map((cell) => [cell.knob, cell.column, cell.parts])).toEqual([["rearWing", "full", ["rearWing"]]]);
    expect(fixed.map((entry) => entry.row.knob)).toEqual(["frontWing"]);
  });

  test("never drops a setting it has no place for", () => {
    const { groups, more, fixed } = rowsOf([row("somethingNew"), { label: "Caster", value: "-6.9" }]);
    expect(groups).toEqual([]);
    expect(more.map((entry) => entry.row.knob)).toEqual(["somethingNew"]);
    expect(fixed.map((entry) => entry.row.label)).toEqual(["Caster"]);
  });

  test("lays out another game's settings with that game's groups only", () => {
    const groups: SetupEditorGroup[] = [{
      title: () => "Wings",
      rows: [{ label: () => "Wing", knobs: ["FRONTWING.FWSetting", "REARWING.RWSetting"], parts: [["frontWing"], ["rearWing"]], help: () => "Wing help" }],
    }];
    const rows = [row("FRONTWING.FWSetting"), row("REARWING.RWSetting"), row("rearWing"), row("GENERAL.FuelSetting", { fixed: true, value: "Not available" })];
    const result = setupEditorRows([{ title: "Section", rows }], groups);
    expect(result.groups.map((group) => [group.title, group.rows.map((entry) => entry.cells.map((cell) => [cell.knob, cell.column, cell.parts]))])).toEqual([
      ["Wings", [[["FRONTWING.FWSetting", "front", ["frontWing"]], ["REARWING.RWSetting", "rear", ["rearWing"]]]]],
    ]);
    expect(result.more.map((entry) => entry.row.knob)).toEqual(["rearWing"]);
    expect(result.fixed.map((entry) => entry.row.value)).toEqual(["Not available"]);
  });
});

describe("steppedValue", () => {
  const camber = row("frontCamber", { scale: 10, step: 0.5, min: -4, max: -1, unit: "\u00b0" });

  test("steps in displayed units and returns the stored value", () => {
    expect(steppedValue(camber, -0.3, 1)).toBe(-0.25);
    expect(displayWithUnit(camber, -0.3)).toBe("-3\u00b0");
  });

  test("stops at the car's limits", () => {
    expect(steppedValue(camber, -0.38, -1)).toBe(-0.4);
    expect(steppedValue(camber, -0.4, -1)).toBeUndefined();
    expect(steppedValue(camber, undefined, 1)).toBeUndefined();
  });

  test("steps freely when the setting has no limits", () => {
    expect(steppedValue(row("clicks"), 0, -1)).toBe(-1);
    expect(steppedValue(row("clicks"), 1000, 1)).toBe(1001);
  });

  test("cannot step below a minimum of 0", () => {
    const index = row("REARWING.RWSetting", { min: 0, step: 1 });
    expect(steppedValue(index, 1, -1)).toBe(0);
    expect(steppedValue(index, 0, -1)).toBeUndefined();
    expect(steppedValue(index, 0, 1)).toBe(1);
  });

  test.each([
    { at: "above", value: 8, lower: 7, higher: undefined },
    { at: "just above", value: 6.4, lower: 5.4, higher: undefined },
    { at: "exactly at the maximum of", value: 6, lower: 5, higher: undefined },
    { at: "inside", value: 5, lower: 4, higher: 6 },
    { at: "less than a step inside", value: 5.5, lower: 4.5, higher: 6 },
    { at: "exactly at the minimum of", value: 2, lower: undefined, higher: 3 },
    { at: "just below", value: 1.6, lower: undefined, higher: 2.6 },
    { at: "below", value: -5, lower: undefined, higher: -4 },
  ])("a value $at the range never jumps across it", ({ value, lower, higher }) => {
    const wing = row("rearWing", { min: 2, max: 6, step: 1 });
    expect([steppedValue(wing, value, -1), steppedValue(wing, value, 1)]).toEqual([lower, higher]);
  });
});

import { describe, expect, test } from "bun:test";
import type { SetupContentRow } from "@raceiq/shared/racing/setups/content";
import { displayWithUnit, setupEditorRows, steppedValue } from "../../ui/setup-tune/setup-editor-rows";

const row = (knob: string, extra: Partial<SetupContentRow> = {}): SetupContentRow => ({ label: knob, value: "1", knob, ...extra });
const rowsOf = (rows: SetupContentRow[]) => setupEditorRows([{ title: "Section", rows }]);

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
});

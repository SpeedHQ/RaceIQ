import { describe, expect, test } from "bun:test";
import { compareSettings } from "../../ui/tune/browser/compare-settings";
import type { SetupSetting } from "../../ui/tune/browser/types";

const compare = (...settings: (Omit<SetupSetting, "label"> | null)[]) => {
  const comparison = compareSettings(settings.map((setting) => [{ title: "Tires", rows: setting ? [{ label: "Front", ...setting }] : [] }]));
  return { ...comparison, row: comparison.groups[0]!.rows[0]! };
};

describe("comparing settings", () => {
  test("two numbers give B minus A with the precision of the more exact one", () => {
    expect(compare({ value: "1.8", unit: "bar" }, { value: "1.85", unit: "bar" }).row).toMatchObject({ unit: "bar", values: ["1.8", "1.85"], delta: "+0.05", different: true });
    expect(compare({ value: "-1.5\u00b0" }, { value: "-2.0\u00b0" }).row.delta).toBe("\u22120.5");
  });

  test("equal numbers written differently are no difference", () => {
    const { row, differenceCount, settingCount } = compare({ value: "1.0" }, { value: "1" });
    expect(row).toMatchObject({ same: [true, true], delta: null, different: false });
    expect([differenceCount, settingCount]).toEqual([0, 1]);
  });

  test("a setting one setup lacks counts as a difference without B minus A", () => {
    const { row, differenceCount } = compare(null, { value: "3" });
    expect(row).toMatchObject({ values: [null, "3"], same: [false, false], delta: null });
    expect(differenceCount).toBe(1);
  });

  test("texts compare as text", () => {
    expect(compare({ value: "Soft" }, { value: "Soft" }).differenceCount).toBe(0);
    expect(compare({ value: "Soft" }, { value: "Hard" }).row).toMatchObject({ different: true, delta: null });
  });

  test("values in different units are never subtracted, and each keeps its unit", () => {
    const { row } = compare({ value: "1.8", unit: "bar" }, { value: "26.1", unit: "psi" });
    expect(row).toMatchObject({ values: ["1.8 bar", "26.1 psi"], delta: null, different: true });
    expect(row.unit).toBeUndefined();
  });

  test("with three or four setups each is measured against the first", () => {
    const { row } = compare({ value: "1" }, { value: "2" }, { value: "1" }, null);
    expect(row).toMatchObject({ values: ["1", "2", "1", null], same: [false, false, true, false], delta: null });
  });
});

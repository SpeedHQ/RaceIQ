import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { parseSVM, writeSVM } from "@raceiq/game-lmu-metadata/setups/svm";
import type { SetupContentRow } from "@raceiq/shared/racing/setups/content";
import { lmuSetupEditorAdapter, lmuSetupSections } from "../../ui/lmu/lmu-setup-editor-adapter";
import { setupEditorRows, steppedValue } from "../../ui/setup-tune/setup-editor-rows";

const fixture = join(import.meta.dirname, "../../../game-lmu-metadata/test/fixtures/SECTORFLOW_DRY_LMP3DKR_FUJ_0904_V2_Q.svm");
const parsed = parseSVM(new Uint8Array(readFileSync(fixture)));
if (!parsed.ok) throw new Error(parsed.error);
const setup = parsed.document;
const sections = lmuSetupSections(setup, { lockedReasons: true });
const rows = sections.flatMap((section) => section.rows);
const layout = setupEditorRows(sections, lmuSetupEditorAdapter.groups);
const cells = layout.groups.flatMap((group) => group.rows.flatMap((row) => row.cells));

function rowFor(knob: string): SetupContentRow {
  const row = rows.find((candidate) => candidate.knob === knob);
  if (!row) throw new Error(`No editable row for ${knob}`);
  return row;
}

describe("LMU setup in the shared editor", () => {
  test("a setting shown on several garage pages gets one row", () => {
    const knobs = rows.flatMap((row) => (row.knob ? [row.knob] : []));
    expect(knobs).toContain("GENERAL.FuelSetting");
    expect(new Set(knobs).size).toBe(knobs.length);
  });

  test("index 0 steps up but not down", () => {
    const row = rowFor("BODYAERO.BrakeDuctRearSetting");
    expect(row.num).toBe(0);
    expect(steppedValue(row, 0, -1)).toBeUndefined();
    expect(steppedValue(row, 0, 1)).toBe(1);
  });

  test("a saved value reads as in the file, a changed one as its click and the distance moved", () => {
    const row = rowFor("REARWING.RWSetting");
    expect(lmuSetupEditorAdapter.formatValue(row, 7)).toBe("8.5 deg");
    expect(lmuSetupEditorAdapter.formatValue(row, 9)).toBe("9 (+2)");
    expect(lmuSetupEditorAdapter.formatValue(row, 6)).toBe("6 (-1)");
  });

  test("narrow columns show the number, then the signed click change", () => {
    const row = rowFor("REARWING.RWSetting");
    expect(lmuSetupEditorAdapter.formatNarrowValue!(row, 7)).toBe("8.5");
    expect(lmuSetupEditorAdapter.formatNarrowValue!(row, 9)).toBe("+2");
    expect(lmuSetupEditorAdapter.formatNarrowValue!(row, 6)).toBe("-1");
  });

  test("a value RaceIQ changed and saved never reads as the old physical value", () => {
    const saved = parseSVM(writeSVM(setup, [{ id: "REARWING.RWSetting", delta: 1 }]));
    if (!saved.ok) throw new Error(saved.error);
    const row = lmuSetupSections(saved.document).flatMap((section) => section.rows).find((candidate) => candidate.knob === "REARWING.RWSetting")!;
    expect(lmuSetupEditorAdapter.formatValue(row, 8)).toBe("8 (+1)");
    expect(lmuSetupEditorAdapter.formatNarrowValue!(row, 8)).toBe("+1");
  });

  test("a setting the car does not offer is listed as fixed with its reason, never as a control", () => {
    expect(cells.map((cell) => cell.knob)).not.toContain("FRONTWING.FWSetting");
    expect(layout.more.map(({ row }) => row.knob)).not.toContain("GENERAL.FuelCapacitySetting");
    expect(layout.fixed.map(({ row }) => row.value)).toContain("N/A: Fuel carried is derived");
  });

  test("each corner lights up its own wheel, and axle settings their own end", () => {
    const parts = (knob: string) => cells.find((cell) => cell.knob === knob)?.parts;
    expect(parts("FRONTLEFT.PressureSetting")).toEqual(["wheelFL"]);
    expect(parts("REARRIGHT.PressureSetting")).toEqual(["wheelRR"]);
    expect(parts("SUSPENSION.FrontAntiSwaySetting")).toEqual(["frontAxle"]);
    expect(parts("SUSPENSION.RearAntiSwaySetting")).toEqual(["rearAxle"]);
    expect(parts("REARWING.RWSetting")).toEqual(["rearWing"]);
  });

  test("no editable setting is lost between the car view and the rest", () => {
    const shown = [...cells.map((cell) => cell.knob), ...layout.more.map(({ row }) => row.knob!)].sort();
    expect(shown).toEqual(rows.flatMap((row) => (row.knob && !row.fixed ? [row.knob] : [])).sort());
  });
});

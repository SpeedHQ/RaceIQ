import { describe, expect, test } from "bun:test";
import { TOOL_WIDGET_SCHEMAS, type ToolWidgetName } from "../../../integrations/ai/tool-widgets";

const lap = (lapId: number, lapNumber: number, lapTime: number) => ({ lapId, lapNumber, lapTime });
const change = { component: "Front Wing", from: 20, to: 21, min: 0, max: 50 };
const brake = {
  measurement: "first-brake-application", directionToTryOnTarget: "earlier", phase: "entry",
  targetLap: 4, referenceLap: 7, metres: 8, targetLapDistanceM: 412, testBrakeOnDistanceM: 404,
};
const cornerRow = { name: "T4", targetSeconds: 5.21, referenceSeconds: 5.02, referenceLap: 7, quickerBySeconds: 0.19, instruction: brake };

const displayable: Record<ToolWidgetName, unknown> = {
  compare_laps: { ok: true, lapA: lap(1, 4, 90), lapB: lap(2, 7, 90.25), timeDeltaSec: -0.25, corners: [{ label: "T1", deltaSeconds: 0.15, timeA: 5.15, timeB: 5 }], notes: ["ignored"] },
  get_compare_analysis: { available: true, lapAId: 1, lapBId: 2, analysis: { segments: [{ name: "T1", deltaSeconds: 0.15 }, { name: "T2" }] } },
  get_segment_gaps: { available: true, targetLap: 4, referenceLap: 7, practiceComparison: false, segments: [{ name: "T1", targetMinusReferenceSeconds: null }] },
  preview_change: { ok: true, noop: false, scale: "native", ...change },
  apply_changes: { ok: true, version: 2, label: "v2", fileName: "v2.json", fileWritten: false, scale: "clicks", applied: [{ ...change, min: null, max: null }], skipped: [{ component: "Rear Wing", reason: "at limit" }] },
  select_corner_action: [cornerRow],
  record_drill: { ok: true, version: 2, label: "v1.1", title: "Brake later into T4", instruction: "Hold to the 40 m board.", corners: [] },
  compare_f1_setup_to_catalog: { available: true, lapId: 1, trackName: "Monza", currentSetup: { frontWing: 20 }, references: [{ rank: 1, lapTime: "1:20.000", team: "Any", author: "a", weather: "Dry", inputDevice: "Wheel", setup: { frontWing: 24 }, delta: { frontWing: 4 } }] },
};

const plain: [string, ToolWidgetName, unknown][] = [
  ["a refused comparison", "compare_laps", { ok: false, error: "Lap not found" }],
  ["a comparison without corners", "compare_laps", { ...displayable.compare_laps as object, corners: [] }],
  ["an analysis that does not exist", "get_compare_analysis", { available: false, reason: "none" }],
  ["gaps without a reference lap", "get_segment_gaps", { available: false, reason: "No reference lap" }],
  ["a preview that changes nothing", "preview_change", { ok: true, noop: true, message: "already at the limit" }],
  ["an apply saved before the file flag existed", "apply_changes", { ...displayable.apply_changes as object, fileWritten: undefined }],
  ["a brake instruction without a brake point to try", "select_corner_action", [{ ...cornerRow, instruction: { ...brake, testBrakeOnDistanceM: undefined } }]],
  ["corners without any instruction", "select_corner_action", [{ ...cornerRow, instruction: null }]],
  ["an unconfirmed drill", "record_drill", { ok: false, error: "not confirmed" }],
  ["a catalog without setups for the track", "compare_f1_setup_to_catalog", { ...displayable.compare_f1_setup_to_catalog as object, references: [] }],
];

describe("tool results with a card", () => {
  test.each(Object.entries(displayable) as [ToolWidgetName, unknown][])("%s shows its success result", (tool, result) => {
    expect(TOOL_WIDGET_SCHEMAS[tool].safeParse(result).success).toBe(true);
  });

  test.each(plain)("%s has no card", (_case, tool, result) => {
    expect(TOOL_WIDGET_SCHEMAS[tool].safeParse(result).success).toBe(false);
  });
});

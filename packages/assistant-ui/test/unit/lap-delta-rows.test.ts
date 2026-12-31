import { describe, expect, test } from "bun:test";
import { lapDelta } from "../../ui/assistant-ui/tool-widgets/lap-delta-rows";

const compareLaps = (corners: { label: string; deltaSeconds: number; timeA: number; timeB: number }[], lapNumbers = [4, 7]) => lapDelta({
  tool: "compare_laps",
  data: { ok: true, lapA: { lapId: 1, lapNumber: lapNumbers[0]!, lapTime: 90 }, lapB: { lapId: 2, lapNumber: lapNumbers[1]!, lapTime: 90.25 }, timeDeltaSec: -0.25, corners },
});

describe("lap delta rows", () => {
  test("a comparison keeps lap A minus lap B, and tells an unmeasured corner from an equal one", () => {
    expect(compareLaps([
      { label: "T1", deltaSeconds: 0.15, timeA: 5.15, timeB: 5 },
      { label: "T2", deltaSeconds: -0.4, timeA: 6, timeB: 6.4 },
      { label: "T3", deltaSeconds: 0, timeA: 0, timeB: 0 },
      { label: "T4", deltaSeconds: 0, timeA: 4, timeB: 4 },
    ])).toEqual({
      subjectLap: 4, referenceLap: 7, total: -0.25, practice: false, biggest: 1,
      rows: [{ name: "T1", seconds: 0.15 }, { name: "T2", seconds: -0.4 }, { name: "T3", seconds: null }, { name: "T4", seconds: 0 }],
    });
  });

  test("laps with the same number in two sessions are not named by that number", () => {
    expect(compareLaps([{ label: "T1", deltaSeconds: 0.1, timeA: 5.1, timeB: 5 }], [4, 4])).toMatchObject({ subjectLap: null, referenceLap: null });
  });

  test("a saved analysis has no lap numbers or total, and a missing delta is not measured", () => {
    expect(lapDelta({
      tool: "get_compare_analysis",
      data: { available: true, lapAId: 1, lapBId: 2, analysis: { segments: [{ name: "Main straight" }, { name: "T1", deltaSeconds: 0.2 }] } },
    })).toEqual({ subjectLap: null, referenceLap: null, total: null, practice: false, biggest: 1, rows: [{ name: "Main straight", seconds: null }, { name: "T1", seconds: 0.2 }] });
  });

  test("segment gaps keep target minus reference and the first of two equal swings leads", () => {
    expect(lapDelta({
      tool: "get_segment_gaps",
      data: {
        available: true, targetLap: 3, referenceLap: 9, practiceComparison: true,
        segments: [{ name: "T1", targetMinusReferenceSeconds: null }, { name: "T2", targetMinusReferenceSeconds: 0.3 }, { name: "T3", targetMinusReferenceSeconds: -0.3 }],
      },
    })).toMatchObject({ subjectLap: 3, referenceLap: 9, total: null, practice: true, biggest: 1 });
  });

  test("laps that match everywhere have no biggest swing", () => {
    expect(compareLaps([{ label: "T1", deltaSeconds: 0, timeA: 5, timeB: 5 }]).biggest).toBeNull();
  });
});

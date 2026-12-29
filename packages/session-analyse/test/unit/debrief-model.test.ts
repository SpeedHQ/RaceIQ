import { describe, expect, test } from "bun:test";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { buildTrackPath, cornerLabelsAt, selectPriorities } from "../../ui/debrief-model";

const insight = (id: string, severity: LapInsight["severity"], timeLossS?: number): LapInsight =>
  ({ id, category: "driving", severity, label: id, detail: "", frameIndices: [], occurrencePackets: [], timeLossS });

describe("debrief priorities", () => {
  test("ranks estimated loss before severity, drops unquantified info and caps at three", () => {
    const picked = selectPriorities([
      insight("note", "info"),
      insight("warning", "warning"),
      insight("critical", "critical"),
      insight("small-loss", "info", 0.07),
      insight("big-loss", "warning", 0.18),
    ]);
    expect(picked.map(({ id }) => id)).toEqual(["big-loss", "small-loss", "critical"]);
  });

  test("keeps only the worst finding when several wheels report the same fault", () => {
    const picked = selectPriorities([
      { ...insight("overheat-FL", "warning"), label: "Tire Overheat" },
      { ...insight("overheat-FR", "critical"), label: "Tire Overheat" },
      insight("coasting", "warning"),
    ]);
    expect(picked.map(({ id }) => id)).toEqual(["overheat-FR", "coasting"]);
  });

  test("names each corner once and ignores straights", () => {
    const corners = [{ label: "T1", distanceStart: 0.1, distanceEnd: 0.2 }, { label: "T2", distanceStart: 0.5, distanceEnd: 0.6 }];
    expect(cornerLabelsAt(corners, [0.15, 0.3, 0.55, 0.18])).toEqual(["T1", "T2"]);
  });
});

describe("debrief track path", () => {
  test("locates fractions by distance when outline points are unevenly spaced", () => {
    const path = buildTrackPath([{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 2, z: 0 }, { x: 100, z: 0 }]);
    expect(path?.at(0.5)).toEqual({ x: 50, z: 0 });
    expect(path?.section(0.5, 1)).toBe("50,0 100,0");
  });

  test("rejects outlines that cannot be drawn", () => {
    expect(buildTrackPath([])).toBeNull();
    expect(buildTrackPath([{ x: 1, z: 1 }, { x: 1, z: 1 }, { x: 1, z: 1 }])).toBeNull();
  });
});

import { describe, test, expect } from "bun:test";
import { detectCornerRegions } from "@raceiq/shared/racing/tracks/curation/segment-align-detect";

describe("detectCornerRegions degenerate outlines", () => {
  test("tightly spaced outline shorter than the curvature window yields no corners", () => {
    // 25 points 0.1 m apart: curvature window (12 m) spans far more than the outline.
    const outline = Array.from({ length: 25 }, (_, i) => ({ x: i * 0.1, z: 0 }));
    expect(() => detectCornerRegions(outline)).not.toThrow();
    expect(detectCornerRegions(outline).corners).toEqual([]);
  });

  test("all-identical points yield no corners", () => {
    const outline = Array.from({ length: 30 }, () => ({ x: 5, z: 5 }));
    expect(detectCornerRegions(outline).corners).toEqual([]);
  });

  test("non-finite coordinates yield no corners", () => {
    const outline = Array.from({ length: 30 }, (_, i) => ({ x: i * 10, z: i === 7 ? Number.NaN : 0 }));
    expect(detectCornerRegions(outline).corners).toEqual([]);
  });
});

import { describe, expect, it } from "bun:test";
import { buildTrackGeometry, lapFractionMarker, selectTrackOutline, trackMapSource } from "../../src/lib/overlay-widgets/track-map";
import { makeSchema } from "./helpers";

const square = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }, { x: 0, z: 100 }];

describe("trackMapSource", () => {
  it("uses world position when the game reports it", () => {
    expect(trackMapSource(makeSchema(["motion.position-x", "motion.position-z"], "acc"))).toBe("position");
  });

  it("falls back to lap fraction when position is unavailable (iRacing)", () => {
    const schema = makeSchema([
      { id: "motion.position-x", mappingStatus: "unavailable" },
      { id: "motion.position-z", mappingStatus: "unavailable" },
      "timing.lap-fraction",
    ], "iracing");
    expect(trackMapSource(schema)).toBe("lap-fraction");
  });

  it("is unsupported with neither position nor lap fraction", () => {
    const schema = makeSchema([
      { id: "motion.position-x", mappingStatus: "unavailable" },
      "motion.position-z",
      { id: "timing.lap-fraction", mappingStatus: "unavailable" },
    ], "fm-2023");
    expect(trackMapSource(schema)).toBeUndefined();
  });
});

describe("selectTrackOutline", () => {
  it("prefers the boundary centre line, then the recorded outline", () => {
    expect(selectTrackOutline({ centerLine: square }, null)).toEqual({ points: square, closed: true });
    const recorded = { points: square.slice().reverse(), closed: false };
    expect(selectTrackOutline({ centerLine: null }, recorded)).toEqual({ points: recorded.points, closed: false });
  });

  it("accepts a bare point array and rejects short or missing outlines", () => {
    expect(selectTrackOutline(null, square)).toEqual({ points: square, closed: true });
    expect(selectTrackOutline(null, [{ x: 0, z: 0 }])).toBeNull();
    expect(selectTrackOutline(null, null)).toBeNull();
    expect(selectTrackOutline({ centerLine: null }, { points: [] })).toBeNull();
  });
});

describe("track geometry", () => {
  it("fits the outline with mirrored X and closes the path", () => {
    const geometry = buildTrackGeometry({ points: square, closed: true }, 124, 124, 12);
    expect(geometry.path).toBe("M112.0 12.0 L12.0 12.0 L12.0 112.0 L112.0 112.0 Z");
    expect(geometry.toCanvas({ x: 0, z: 0 })).toEqual({ x: 112, y: 12 });
    expect(buildTrackGeometry({ points: square, closed: false }, 124, 124).path.endsWith("Z")).toBe(false);
  });

  it("places the marker by lap fraction along the outline", () => {
    const outline = { points: square, closed: true };
    const point = lapFractionMarker(0.125, outline)!;
    expect(point.z).toBeCloseTo(0, 6);
    expect(point.x).toBeGreaterThan(0);
    expect(lapFractionMarker(undefined, outline)).toBeNull();
  });
});

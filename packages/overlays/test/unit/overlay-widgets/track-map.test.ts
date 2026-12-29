import { describe, expect, it } from "bun:test";
import { advanceHeading, buildTrackGeometry, createHeadingState, headingUpRotation, lapFractionMarker, proximityRadiusM, selectTrackOutline, trackMapSource, trackWindowTransform } from "../../../ui/lib/overlay-widgets/track-map";
import { makeSchema } from "../../support/overlay-widgets";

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

describe("trackWindowTransform", () => {
  const bounds = { minX: 0, maxX: 1000, minZ: 0, maxZ: 500 };

  it("fits the bounds with padding when not zoomed", () => {
    const { scale, offsetX, offsetZ } = trackWindowTransform(bounds, 220, 120, 10);
    expect(scale).toBeCloseTo(0.2, 9);
    expect(offsetX).toBeCloseTo(10, 9);
    expect(offsetZ).toBeCloseTo(10, 9);
  });

  it("centres the car and maps the short side to the zoomed window in proximity", () => {
    const center = { x: 400, z: 250 };
    const { scale, offsetX, offsetZ } = trackWindowTransform(bounds, 400, 200, 20, { center, radiusM: proximityRadiusM(2) });
    expect(scale).toBeCloseTo(200 / 300, 9);
    expect(offsetX + (center.x - bounds.minX) * scale).toBeCloseTo(200, 9);
    expect(offsetZ + (center.z - bounds.minZ) * scale).toBeCloseTo(100, 9);
  });
});

describe("proximity heading", () => {
  it("rotates the direction of travel to point up once the car has moved", () => {
    const state = createHeadingState();
    advanceHeading(state, { x: 0, z: 0 }, 0);
    advanceHeading(state, { x: 1, z: 0 }, 16);
    expect(state.angle).toBeNull();
    advanceHeading(state, { x: 10, z: 0 }, 32);
    const rotation = headingUpRotation(state.angle!);
    expect(Math.cos(rotation)).toBeCloseTo(0, 9);
    expect(Math.sin(rotation)).toBeCloseTo(-1, 9);
  });

  it("eases a new heading in over successive frames instead of snapping", () => {
    const state = createHeadingState();
    advanceHeading(state, { x: 0, z: 0 }, 0);
    advanceHeading(state, { x: 10, z: 0 }, 16);
    advanceHeading(state, { x: 10, z: 10 }, 32);
    expect(state.angle!).toBeGreaterThan(0);
    expect(state.angle!).toBeLessThan(Math.PI / 4);
    advanceHeading(state, null, 5_000);
    expect(state.angle!).toBeCloseTo(Math.PI / 2, 6);
  });

  it("turns the short way when the heading crosses ±π", () => {
    const state = createHeadingState();
    advanceHeading(state, { x: 0, z: 0 }, 0);
    advanceHeading(state, { x: -10, z: 0.5 }, 16);
    advanceHeading(state, { x: -20, z: 0 }, 32);
    expect(Math.cos(state.angle!)).toBeLessThan(-0.99);
  });

  it("ignores teleports such as a reset to the pits", () => {
    const state = { ...createHeadingState(), anchor: { x: 0, z: 0 }, target: 0, angle: 0, atMs: 0 };
    advanceHeading(state, { x: 0, z: 5_000 }, 16);
    expect(state.angle).toBe(0);
    expect(state.anchor).toEqual({ x: 0, z: 5_000 });
  });
});

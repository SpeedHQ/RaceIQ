import { describe, expect, test } from "bun:test";
import { NewLayerSchema, paintCoverage, paintFrames, type PaintSurface, type Vec3 } from "../../contracts";

const LENGTH = 4;
const HEIGHT = 1;
const WIDTH = 2;

/** A closed box body: 4 m long, 1 m high and 2 m wide, centred on the ground. */
function boxSurface(): PaintSurface {
  const [x, y, z] = [LENGTH / 2, HEIGHT, WIDTH / 2];
  const faces: { normal: Vec3; corners: [Vec3, Vec3, Vec3, Vec3] }[] = [
    { normal: [0, 0, -1], corners: [[-x, 0, -z], [x, 0, -z], [x, y, -z], [-x, y, -z]] },
    { normal: [0, 0, 1], corners: [[-x, 0, z], [x, 0, z], [x, y, z], [-x, y, z]] },
    { normal: [0, 1, 0], corners: [[-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]] },
    { normal: [1, 0, 0], corners: [[x, 0, -z], [x, 0, z], [x, y, z], [x, y, -z]] },
    { normal: [-1, 0, 0], corners: [[-x, 0, -z], [-x, 0, z], [-x, y, z], [-x, y, -z]] },
  ];
  const corners = faces.flatMap(({ corners: [a, b, c, d] }) => [a, b, c, a, c, d]);
  return {
    positions: new Float32Array(corners.flat()),
    normals: new Float32Array(faces.flatMap(({ normal }) => Array.from({ length: 6 }, () => normal).flat())),
    uvs: new Float32Array(corners.length * 2),
    min: [-x, 0, -z],
    max: [x, y, z],
  };
}

const text = (placement: object) => NewLayerSchema.parse({
  kind: "text", name: "Sponsor", text: "RACEIQ", color: "#ffffff",
  placement: { side: "left", x: 0.5, y: 0.5, width: 1, height: 0.25, ...placement },
});

const surface = boxSurface();

describe("paint placement", () => {
  test("art on the left door settles on the left panel and faces away from the right one", () => {
    const frames = paintFrames(surface, text({}));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.center[2]).toBeCloseTo(-WIDTH / 2);
    expect(frames[0]!.n).toEqual([0, 0, -1]);
  });

  test("a panel that only shows its back to the artwork stays unpainted", () => {
    const normals = surface.normals.map((value, index) => (index < 18 ? -value : value));
    expect(paintCoverage(surface, text({}))).toBe(1);
    expect(paintCoverage({ ...surface, normals }, text({}))).toBe(0);
  });

  test("x runs from the front of the car on both sides", () => {
    for (const side of ["left", "right", "top"]) {
      expect(paintFrames(surface, text({ side, x: 0.25 }))[0]!.center[0]).toBeCloseTo(LENGTH / 4);
    }
  });

  test("readable mirrored text runs left to right for someone looking at either side", () => {
    const [left, right] = paintFrames(surface, text({ mirror: "readable" }));
    expect(left!.u[0]).toBeCloseTo(-1);
    expect(right!.u[0]).toBeCloseTo(1);
    expect(right!.v[1]).toBeCloseTo(1);
    expect(right!.center[2]).toBeCloseTo(WIDTH / 2);
  });

  test("exact mirroring reflects the artwork, so both pictures start at the same end of the car", () => {
    const [left, right] = paintFrames(surface, text({ mirror: "exact" }));
    expect(right!.u[0]).toBeCloseTo(left!.u[0]);
    expect(right!.n[2]).toBeCloseTo(1);
  });

  test("a layer hanging over the edge reports the share that lands on the body", () => {
    expect(paintCoverage(surface, text({}))).toBe(1);
    expect(paintCoverage(surface, text({ x: 0 }))).toBeCloseTo(0.5, 1);
  });

  test("a panel further back than the layer reaches takes no paint", () => {
    const stepped = boxSurface();
    for (const corner of [1, 2, 4]) stepped.positions[corner * 3 + 2] = WIDTH;
    expect(paintCoverage(stepped, text({ width: 3, height: 0.9 }))).toBeLessThan(1);
  });

  test("a layer with no bodywork under it has no frame", () => {
    const roofless = boxSurface();
    roofless.positions.fill(0, 36, 54);
    expect(paintFrames(roofless, text({ side: "top" }))).toEqual([]);
    expect(paintCoverage(roofless, text({ side: "top" }))).toBe(0);
  });

  test("a top stripe runs the length of the car", () => {
    const stripe = NewLayerSchema.parse({
      kind: "stripe", name: "Centre stripe", color: "#ffffff",
      placement: { side: "top", x: 0.5, y: 0.5, width: 1, height: 0.3 },
    });
    const [frame] = paintFrames(surface, stripe);
    expect(Math.abs(frame!.u[0])).toBeCloseTo(1);
    expect(frame!.width).toBeGreaterThan(LENGTH);
    expect(frame!.height).toBe(0.3);
  });
});

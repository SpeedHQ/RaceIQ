import { describe, expect, test } from "bun:test";
import { createInputWall, disposeInputWall, updateInputWall } from "../../ui/input-wall";

const point = (x: number, lift: number) => ({ x, y: lift, z: 0, baseY: 0, color: 0xff0000 });

describe("input wall", () => {
  test("drops each lifted point to the road and never bridges separate pedal runs", () => {
    const wall = createInputWall();
    updateInputWall(wall, [[point(0, 0), point(1, 2)], [point(5, 1), point(6, 0)], [point(9, 3)]]);
    // Two quads (one per two-point run); the single-point run draws nothing.
    expect(wall.mesh.geometry.drawRange.count).toBe(12);
    // Vertices alternate top/road: run one's second top, its road foot, then run two's first top.
    expect([...wall.positions.subarray(6, 15)]).toEqual([1, 2, 0, 1, 0, 0, 5, 1, 0]);
    const indices = [...wall.indices.subarray(0, 12)];
    // No triangle mixes vertices from run one (0–3) and run two (4–7).
    for (let t = 0; t < 12; t += 3) {
      const triangle = indices.slice(t, t + 3);
      expect(triangle.every((index) => index < 4) || triangle.every((index) => index >= 4)).toBe(true);
    }
    expect(wall.mesh.visible).toBe(true);
    updateInputWall(wall, []);
    expect(wall.mesh.visible).toBe(false);
    disposeInputWall(wall);
  });
});

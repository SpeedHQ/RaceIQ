import { describe, expect, test } from "bun:test";
import { stationFractions } from "@raceiq/tooling-data/tracks/station-fractions";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

const p = (x: number, z: number): Point => ({ x, z });
const straight = Array.from({ length: 11 }, (_, i) => p(i, 0));
const section = (x: number, rightZ: number, leftZ: number) => ({ right: p(x, rightZ), left: p(x, leftZ) });

function fractionsFor(sections: { right: Point; left: Point }[], line: Point[], closed: boolean) {
  return stationFractions(sections.map((s) => s.left), sections.map((s) => s.right), line, closed);
}

describe("stationFractions", () => {
  test("open route pins both end stations to mid-road and measures interior crossings", () => {
    const sections = [section(0.5, -1, 1), section(3.5, -1, 3), section(6.5, -2, 2), section(9.5, -1, 1)];
    expect(fractionsFor(sections, straight, false)).toEqual([0.5, 0.25, 0.5, 0.5]);
  });

  test("zero-width stations report mid-road", () => {
    const sections = [section(2.5, 0, 0), section(4.5, -1, 1)];
    expect(fractionsFor(sections, straight, true)).toEqual([0.5, 0.5]);
  });

  test("sections outside the line or parallel to it report -1 and later sections recover", () => {
    const sections = [section(5.5, -1, 1), section(50, -1, 1), { right: p(2, 0), left: p(8, 0) }, section(5.5, -1, 3), section(6.5, -1, 1)];
    expect(fractionsFor(sections, straight, false)).toEqual([0.5, -1, -1, 0.25, 0.5]);
  });

  test("closed circuit wraps the search window and the final segment", () => {
    const square = [p(0, 0), p(10, 0), p(10, 10), p(0, 10)];
    const sections = [section(5, -1, 1), { right: p(-1, 5), left: p(1, 5) }, { right: p(11, 5), left: p(9, 5) }];
    const result = fractionsFor(sections, square, true);
    expect(result[0]).toBeCloseTo(0.5);
    expect(result[1]).toBeCloseTo(0.5);
    expect(result[2]).toBeCloseTo(0.5);
  });

  test("closed circuit falls back to the nearest wrapped station when no crossing is found", () => {
    const square = [p(0, 0), p(10, 0), p(10, 10), p(0, 10)];
    const sections = [section(5, -1, 1), section(30, 30, 31), section(5, -1, 1)];
    expect(fractionsFor(sections, square, true)).toEqual([0.5, -1, 0.5]);
  });

  test("a non-finite line point yields NaN instead of being skipped", () => {
    const line = [p(Number.NaN, 0), p(10, 0)];
    const sections = [section(1, -1, 1), section(5, -1, 1), section(9, -1, 1)];
    const result = fractionsFor(sections, line, false);
    expect(result[0]).toBe(0.5);
    expect(Number.isNaN(result[1])).toBe(true);
  });
});

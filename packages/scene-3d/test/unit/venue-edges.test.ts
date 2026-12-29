import { expect, test } from "bun:test";
import { venueEdges } from "../../src/rendering/venue-edges";

const segments = (lines: Float32Array) => lines.length / 6;

test("flat ground split at UV seams draws only its outer boundary", () => {
  // Two quads side by side; the middle column is duplicated as a seam would be.
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1,
    1, 0, 0, 2, 0, 0, 2, 0, 1, 1, 0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  const { lines, kerbLines } = venueEdges(positions, indices, [{ start: 0, count: 12, kerb: false }]);
  expect(segments(lines)).toBe(6);
  expect(segments(kerbLines)).toBe(0);
});

test("creases sharper than 30 degrees are lined and gentle slopes are not", () => {
  const fold = (rise: number) => venueEdges(
    new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 2, rise, 0, 2, rise, 1]),
    new Uint16Array([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2]),
    [{ start: 0, count: 12, kerb: false }],
  ).lines;
  // Boundary is 6 segments; the shared fold adds one when it is a crease.
  expect(segments(fold(0.2))).toBe(6);
  expect(segments(fold(1))).toBe(7);
});

test("authored double-sided faces count as coplanar and kerb boundaries keep the kerb colour", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const { lines, kerbLines } = venueEdges(positions, new Uint16Array([0, 1, 2, 0, 2, 1]), [
    { start: 0, count: 3, kerb: false },
    { start: 3, count: 3, kerb: true },
  ]);
  expect(segments(lines)).toBe(0);
  expect(segments(kerbLines)).toBe(0);
  const kerb = venueEdges(positions, new Uint16Array([0, 1, 2]), [{ start: 0, count: 3, kerb: true }]);
  expect(segments(kerb.lines)).toBe(0);
  expect(segments(kerb.kerbLines)).toBe(3);
});

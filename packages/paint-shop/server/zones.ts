import type { PaintSide, PaintSurface } from "../contracts";

type Range = readonly [from: number, to: number];
/** Spans in placement fractions of a side. */
type ZoneSpan = readonly [id: string, name: string, x: Range, y: Range];

// Where these parts sit on a typical closed car; only the body's bounds are known, so none of them is exact.
const SIDE_SPANS: readonly ZoneSpan[] = [
  ["front_wing", "front wing", [0.1, 0.3], [0.4, 0.65]],
  ["door", "door", [0.36, 0.62], [0.25, 0.6]],
  ["rear_wing", "rear wing", [0.66, 0.9], [0.45, 0.7]],
  ["sill", "sill", [0.32, 0.66], [0.1, 0.22]],
];
const SPANS: readonly (readonly [PaintSide, readonly ZoneSpan[]])[] = [
  ["left", SIDE_SPANS.map(([id, name, x, y]) => [`left_${id}`, `Left ${name}`, x, y])],
  ["right", SIDE_SPANS.map(([id, name, x, y]) => [`right_${id}`, `Right ${name}`, x, y])],
  ["top", [
    ["bonnet", "Bonnet", [0.08, 0.28], [0.2, 0.8]],
    ["roof", "Roof, without the windscreen", [0.44, 0.62], [0.25, 0.75]],
    ["engine_cover", "Engine cover or boot", [0.8, 0.95], [0.2, 0.8]],
  ]],
  ["front", [["front_bumper", "Front bumper", [0.1, 0.9], [0.1, 0.4]]]],
  ["rear", [["rear_bumper", "Rear bumper", [0.1, 0.9], [0.1, 0.4]]]],
];

const middle = ([from, to]: Range) => (from + to) / 2;
const metres = ([from, to]: Range, size: number) => Math.round((to - from) * size * 100) / 100;

/** The body parts a layer can aim for, estimated from the body's bounds. */
export function paintZones({ min, max }: Pick<PaintSurface, "min" | "max">) {
  const [length, height, width] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return SPANS.flatMap(([side, spans]) => spans.map(([id, name, x, y]) => ({
    id, name, side, x: middle(x), y: middle(y),
    // On top a picture's width runs across the car, and `x` along it.
    ...(side === "top" ? { width: metres(y, width), height: metres(x, length) }
      : { width: metres(x, side === "front" || side === "rear" ? width : length), height: metres(y, height) }),
    approximate: true as const,
  })));
}

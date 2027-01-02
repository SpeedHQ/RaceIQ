import { MIN_FACING, PAINT_SIDES, sideFacing, type PaintSide, type PaintSurface, type Placement, type Vec3 } from "../contracts";

interface Point { x: number; y: number; z: number }

const fraction = (value: number, from: number, to: number) => Math.min(1, Math.max(0, (value - from) / (to - from)));

function normalAt({ positions, normals }: PaintSurface, { x, y, z }: Point): Vec3 {
  let nearest = 0;
  let distance = Infinity;
  for (let at = 0; at < positions.length; at += 3) {
    const reach = (positions[at]! - x) ** 2 + (positions[at + 1]! - y) ** 2 + (positions[at + 2]! - z) ** 2;
    if (reach >= distance) continue;
    nearest = at;
    distance = reach;
  }
  return [normals[nearest]!, normals[nearest + 1]!, normals[nearest + 2]!];
}

/** The side of the car that faces a direction best; `tied` wins when another side faces it equally well. */
export const nearestSide = (direction: Vec3, tied: PaintSide = "left"): PaintSide =>
  PAINT_SIDES.reduce((best, side) => sideFacing(side, direction) > sideFacing(best, direction) ? side : best, tied);

/** The side to paint a point from: the layer's own side while the surface still faces it. */
function sideFor(surface: PaintSurface, point: Point, current: PaintSide): PaintSide {
  const normal = normalAt(surface, point);
  return sideFacing(current, normal) >= MIN_FACING ? current : nearestSide(normal, current);
}

/** Where a point on the body lies in placement fractions; the inverse of the contract's bounding box point. */
export function placementAt(surface: PaintSurface, point: Point, current: PaintSide): Pick<Placement, "side" | "x" | "y"> {
  const { min, max } = surface;
  const side = sideFor(surface, point, current);
  const along = fraction(point.x, max[0], min[0]);
  const up = fraction(point.y, min[1], max[1]);
  const across = fraction(point.z, min[2], max[2]);
  if (side === "left" || side === "right") return { side, x: along, y: up };
  if (side === "top") return { side, x: along, y: across };
  return { side, x: across, y: up };
}

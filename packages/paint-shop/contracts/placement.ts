import type { NewPaintLayer, PaintLayer, PaintSide, Placement } from "./design";
import type { PaintSurface, Vec3 } from "./surface";
import { eachTriangleCell } from "./triangle-cells";

/** The plane a layer is projected from: `u` runs to the picture's right, `v` up, `n` out of the car. */
interface PaintFrame {
  center: Vec3;
  u: Vec3;
  v: Vec3;
  n: Vec3;
  width: number;
  height: number;
  /** How far behind and in front of `center` paint still lands. */
  depth: number;
}

/** A surface must face the layer at least this much (cosine) to take its paint. */
export const MIN_FACING = 0.25;
/** Enough for the curve of a door or bonnet without reaching the panel behind it. */
const LAYER_DEPTH = 0.3;
const WHOLE_CAR = 12;
const GRID = 32;

const AXES: Record<PaintSide, { u: Vec3; v: Vec3; n: Vec3 }> = {
  left: { u: [-1, 0, 0], v: [0, 1, 0], n: [0, 0, -1] },
  right: { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] },
  top: { u: [0, 0, 1], v: [1, 0, 0], n: [0, 1, 0] },
  front: { u: [0, 0, -1], v: [0, 1, 0], n: [1, 0, 0] },
  rear: { u: [0, 0, 1], v: [0, 1, 0], n: [-1, 0, 0] },
};

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const combine = (a: Vec3, s: number, b: Vec3, t: number): Vec3 => [a[0] * s + b[0] * t, a[1] * s + b[1] * t, a[2] * s + b[2] * t];
const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

/** How squarely a surface with this normal faces a side of the car, as a cosine. */
export const sideFacing = (side: PaintSide, normal: Vec3) => dot(normal, AXES[side].n);

const gridSpan = (first: number, last: number) => [Math.max(0, first), Math.min(GRID - 1, last)] as const;

/** The point on the body's bounding box a placement names. */
function boxPoint({ min, max }: PaintSurface, { side, x, y }: Placement): Vec3 {
  const along = lerp(max[0], min[0], x);
  const up = lerp(min[1], max[1], y);
  if (side === "left") return [along, up, min[2]];
  if (side === "right") return [along, up, max[2]];
  if (side === "top") return [along, max[1], lerp(min[2], max[2], y)];
  return [side === "front" ? max[0] : min[0], up, lerp(min[2], max[2], x)];
}

function flatFrame(surface: PaintSurface, layer: NewPaintLayer | PaintLayer): PaintFrame {
  const { placement } = layer;
  const axes = AXES[placement.side];
  const stripe = layer.kind === "stripe";
  // A stripe without rotation follows the car's length, which on top is the picture's up direction.
  const angle = (placement.rotation + (stripe && placement.side === "top" ? 90 : 0)) * Math.PI / 180;
  return {
    center: boxPoint(surface, placement),
    u: combine(axes.u, Math.cos(angle), axes.v, Math.sin(angle)),
    v: combine(axes.v, Math.cos(angle), axes.u, -Math.sin(angle)),
    n: axes.n,
    width: stripe ? WHOLE_CAR * 2 : placement.width,
    height: placement.height,
    depth: stripe ? WHOLE_CAR : LAYER_DEPTH,
  };
}

/** Visits each cell of a grid over the frame that a surface facing it covers, with its height above `center`. */
function scanFrame(surface: PaintSurface, frame: PaintFrame, visit: (cell: number, height: number) => void): void {
  const { positions, normals } = surface;
  const { center, u, v, n, width, height } = frame;
  const at = (source: Float32Array, corner: number): Vec3 => [source[corner * 3]!, source[corner * 3 + 1]!, source[corner * 3 + 2]!];
  for (let corner = 0; corner < positions.length / 3; corner += 3) {
    if (dot(at(normals, corner), n) < MIN_FACING) continue;
    const points = [0, 1, 2].map(offset => {
      const relative = combine(at(positions, corner + offset), 1, center, -1);
      return [(dot(relative, u) / width + 0.5) * GRID, (dot(relative, v) / height + 0.5) * GRID, dot(relative, n)] as const;
    });
    const [a, b, c] = points as [Vec3, Vec3, Vec3];
    eachTriangleCell(a, b, c, gridSpan, (x, y, wb, wc) => {
      if (wb < 0 || wc < 0 || wb + wc > 1) return;
      visit(y * GRID + x, a[2] + (b[2] - a[2]) * wb + (c[2] - a[2]) * wc);
    });
  }
}

/** The frame of a layer, moved from the bounding box onto the body; undefined when the layer misses the car. */
function settledFrame(surface: PaintSurface, layer: NewPaintLayer | PaintLayer): PaintFrame | undefined {
  const frame = flatFrame(surface, layer);
  const heights = new Float32Array(GRID * GRID).fill(-Infinity);
  scanFrame(surface, frame, (cell, height) => { heights[cell] = Math.max(heights[cell]!, height); });
  let nearest: number | undefined;
  let distance = Infinity;
  heights.forEach((height, cell) => {
    const reach = Math.hypot(cell % GRID - GRID / 2 + 0.5, Math.floor(cell / GRID) - GRID / 2 + 0.5);
    if (height === -Infinity || reach >= distance) return;
    nearest = height;
    distance = reach;
  });
  if (nearest === undefined) return;
  return { ...frame, center: combine(frame.center, 1, frame.n, nearest) };
}

/** The same paint on the other half of the car; a readable twin turns the picture round again. */
function twinFrame(surface: PaintSurface, frame: PaintFrame, readable: boolean): PaintFrame {
  const middle = surface.min[2] + surface.max[2];
  const reflect = ([x, y, z]: Vec3): Vec3 => [x, y, -z];
  const u = reflect(frame.u);
  return {
    ...frame,
    center: [frame.center[0], frame.center[1], middle - frame.center[2]],
    u: readable ? [-u[0], -u[1], -u[2]] : u,
    v: reflect(frame.v),
    n: reflect(frame.n),
  };
}

/** Every plane a layer is painted from; empty when it misses the car. */
export function paintFrames(surface: PaintSurface, layer: NewPaintLayer | PaintLayer): PaintFrame[] {
  const frame = settledFrame(surface, layer);
  if (!frame) return [];
  const { mirror } = layer.placement;
  return mirror === "none" ? [frame] : [frame, twinFrame(surface, frame, mirror === "readable")];
}

/** The share of a layer's box that lands on paintable bodywork, 0 to 1. Stripes run past the car, so they count as whole. */
export function paintCoverage(surface: PaintSurface, layer: NewPaintLayer | PaintLayer): number {
  const [frame] = paintFrames(surface, layer);
  if (!frame) return 0;
  if (layer.kind === "stripe") return 1;
  const hit = new Uint8Array(GRID * GRID);
  scanFrame(surface, frame, (cell, height) => { if (Math.abs(height) <= frame.depth) hit[cell] = 1; });
  return hit.reduce((total, cell) => total + cell, 0) / hit.length;
}

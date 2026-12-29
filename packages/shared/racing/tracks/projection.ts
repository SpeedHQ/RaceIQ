/**
 * Single source of truth for projecting track-space points into SVG space.
 *
 * Canonical orientation: plan view, real-world handedness. X maps straight
 * right with (x - minX), Z maps straight down with (z - minZ). Inputs are
 * already canonical, so no axis is mirrored here.
 */

interface Pt {
  x: number;
  z: number;
}

interface ProjectionOptions {
  /** Output box width in SVG units. */
  width: number;
  /** Output box height in SVG units. */
  height: number;
  /** Padding in SVG units, applied to both axes. */
  padPx?: number;
  /**
   * Padding as a fraction of the larger world-space span. Applied in world
   * units before scaling. Mutually exclusive with padPx.
   */
  padFrac?: number;
}

// fallow-ignore-next-line unused-type -- declaration emit names this type in the inferred type of lossMapGeometry in session-analyse
export interface TrackProjection {
  project: (p: Pt) => { x: number; y: number };
  /** SVG units per world unit. */
  scale: number;
  bounds: PointBounds;
}

interface PointBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Extent of the finite points, or null when there are none. */
export function pointBounds(points: Iterable<Pt>): PointBounds | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, z } of points) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return minX === Infinity ? null : { minX, maxX, minZ, maxZ };
}

/**
 * Build a projector from the points that define the extent of the drawing.
 *
 * Pass every point that must be visible (line + track edges), not just the
 * subset being drawn, or the bounds — and therefore the scale and centring —
 * will differ between callers rendering the same track.
 *
 * Returns null when the points are empty or degenerate (zero span).
 */
export function makeTrackProjection(points: Iterable<Pt>, opts: ProjectionOptions): TrackProjection | null {
  const bounds = pointBounds(points);
  if (!bounds) return null;
  const { minX, maxX, minZ, maxZ } = bounds;

  let spanX = maxX - minX;
  let spanZ = maxZ - minZ;
  if (!(Math.max(spanX, spanZ) > 0)) return null;

  const { width, height, padPx = 0, padFrac } = opts;

  // World-space padding widens the span before scaling; pixel padding shrinks
  // the usable box instead. Both end up as uniform slack on all four sides.
  if (padFrac !== undefined) {
    const padWorld = Math.max(spanX, spanZ) * padFrac;
    spanX += padWorld * 2;
    spanZ += padWorld * 2;
  }

  const usableW = width - padPx * 2;
  const usableH = height - padPx * 2;
  if (!(usableW > 0 && usableH > 0)) return null;

  // Uniform scale on both axes so the track keeps its true aspect ratio.
  const scale = Math.min(usableW / spanX, usableH / spanZ);

  // Centre the drawn extent in the box.
  const offX = (width - (maxX - minX) * scale) / 2;
  const offZ = (height - (maxZ - minZ) * scale) / 2;

  return {
    scale,
    bounds,
    project: (p: Pt) => ({
      x: offX + (p.x - minX) * scale,
      y: offZ + (p.z - minZ) * scale,
    }),
  };
}

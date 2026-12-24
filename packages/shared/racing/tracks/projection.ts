/**
 * Single source of truth for projecting track-space points into SVG space.
 *
 * Canonical orientation: plan view, real-world handedness. X maps straight
 * right with (x - minX), Z maps straight down with (z - minZ). Inputs are
 * already canonical, so no axis is mirrored here.
 */

export interface Pt {
  x: number;
  z: number;
}

export interface ProjectionOptions {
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

export interface TrackProjection {
  project: (p: Pt) => { x: number; y: number };
  /** SVG units per world unit. */
  scale: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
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
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
    count++;
  }
  if (count === 0) return null;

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
    bounds: { minX, maxX, minZ, maxZ },
    project: (p: Pt) => ({
      x: offX + (p.x - minX) * scale,
      y: offZ + (p.z - minZ) * scale,
    }),
  };
}

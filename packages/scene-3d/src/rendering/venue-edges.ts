export type EdgeRange = { start: number; count: number; kerb: boolean };
export type VenueEdges = { lines: Float32Array<ArrayBuffer>; kerbLines: Float32Array<ArrayBuffer> };

// Faces meeting within this angle read as one flat surface, so grass and road stay unlined.
const creaseCos = Math.cos(30 * Math.PI / 180);
// Weld split vertices (UV and normal seams) so seams inside a flat surface are not outlined.
const weldScale = 1e3;

type Edge = { a: number; b: number; nx: number; ny: number; nz: number; kerb: boolean; shared: boolean };

/**
 * Feature edges of the indexed triangles in `ranges`: creases sharper than 30 degrees and open
 * boundaries. Opposite-facing duplicates (authored double-sided faces) count as coplanar.
 */
export function venueEdges(positions: Float32Array, indices: Uint16Array | Uint32Array, ranges: readonly EdgeRange[]): VenueEdges {
  const welded = new Int32Array(positions.length / 3).fill(-1);
  const weldIds = new Map<string, number>();
  const weld = (vertex: number) => {
    let id = welded[vertex]!;
    if (id < 0) {
      const p = vertex * 3;
      const key = `${Math.round(positions[p]! * weldScale)},${Math.round(positions[p + 1]! * weldScale)},${Math.round(positions[p + 2]! * weldScale)}`;
      id = weldIds.get(key) ?? weldIds.size;
      weldIds.set(key, id);
      welded[vertex] = id;
    }
    return id;
  };
  const span = welded.length;
  const edges = new Map<number, Edge>();
  const lines: number[] = [];
  const kerbLines: number[] = [];
  const emit = ({ a, b, kerb }: Edge) => {
    const out = kerb ? kerbLines : lines;
    out.push(positions[a * 3]!, positions[a * 3 + 1]!, positions[a * 3 + 2]!, positions[b * 3]!, positions[b * 3 + 1]!, positions[b * 3 + 2]!);
  };
  let nx = 0, ny = 0, nz = 0, kerb = false;
  const visit = (from: number, to: number) => {
    const p = weld(from), q = weld(to);
    if (p === q) return;
    const key = Math.min(p, q) * span + Math.max(p, q);
    const edge = edges.get(key);
    if (!edge) {
      edges.set(key, { a: from, b: to, nx, ny, nz, kerb, shared: false });
    } else if (!edge.shared) {
      edge.shared = true;
      edge.kerb ||= kerb;
      if (Math.abs(edge.nx * nx + edge.ny * ny + edge.nz * nz) < creaseCos) emit(edge);
    }
  };
  for (const range of ranges) {
    kerb = range.kerb;
    for (let i = range.start; i + 2 < range.start + range.count; i += 3) {
      const i0 = indices[i]!, i1 = indices[i + 1]!, i2 = indices[i + 2]!;
      const a = i0 * 3, b = i1 * 3, c = i2 * 3;
      const ux = positions[c]! - positions[b]!, uy = positions[c + 1]! - positions[b + 1]!, uz = positions[c + 2]! - positions[b + 2]!;
      const vx = positions[a]! - positions[b]!, vy = positions[a + 1]! - positions[b + 1]!, vz = positions[a + 2]! - positions[b + 2]!;
      nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz);
      if (!length) continue;
      nx /= length; ny /= length; nz /= length;
      visit(i0, i1);
      visit(i1, i2);
      visit(i2, i0);
    }
  }
  for (const edge of edges.values()) if (!edge.shared) emit(edge);
  return { lines: new Float32Array(lines), kerbLines: new Float32Array(kerbLines) };
}

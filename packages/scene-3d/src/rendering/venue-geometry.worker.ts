import { venueEdges, type EdgeRange, type VenueEdges } from "./venue-edges";

type Span = [offset: number, length: number];
declare const self: Worker;

export type MeshGeometryRequest = {
  data: ArrayBuffer;
  offset: number;
  positions: Span;
  indices: Span;
  indexBytes: 2 | 4;
  /** Wireframe style: feature edges of these ranges replace vertex normals. */
  ranges?: EdgeRange[];
};
export type MeshGeometry = {
  data: ArrayBuffer;
  normals?: Float32Array<ArrayBuffer>;
  edges?: VenueEdges;
  sphere: [x: number, y: number, z: number, radius: number];
};
export type MeshGeometryReply = MeshGeometry | { error: string };

function vertexNormals(positions: Float32Array, indices: Uint16Array | Uint32Array) {
  const normals = new Float32Array(positions.length);
  // Accumulate unnormalized face normals so larger faces contribute more, as in Three.
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!;
    const ux = positions[c]! - positions[b]!, uy = positions[c + 1]! - positions[b + 1]!, uz = positions[c + 2]! - positions[b + 2]!;
    const vx = positions[a]! - positions[b]!, vy = positions[a + 1]! - positions[b + 1]!, vz = positions[a + 2]! - positions[b + 2]!;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    normals[a] += x; normals[a + 1] += y; normals[a + 2] += z;
    normals[b] += x; normals[b + 1] += y; normals[b + 2] += z;
    normals[c] += x; normals[c + 1] += y; normals[c + 2] += z;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const nx = normals[i]!, ny = normals[i + 1]!, nz = normals[i + 2]!;
    const scale = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    normals[i] = nx * scale; normals[i + 1] = ny * scale; normals[i + 2] = nz * scale;
  }
  return normals;
}

function prepare({ data, offset, positions: [p, vertices], indices: [i, corners], indexBytes, ranges }: MeshGeometryRequest): MeshGeometry {
  const positions = new Float32Array(data, offset + p, vertices);
  const indices = indexBytes === 2 ? new Uint16Array(data, offset + i, corners) : new Uint32Array(data, offset + i, corners);
  const surface = ranges ? { edges: venueEdges(positions, indices, ranges) } : { normals: vertexNormals(positions, indices) };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
  }
  if (!positions.length) return { data, ...surface, sphere: [0, 0, 0, 0] };
  const x = (minX + maxX) * 0.5, y = (minY + maxY) * 0.5, z = (minZ + maxZ) * 0.5;
  let radiusSq = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i]! - x, dy = positions[i + 1]! - y, dz = positions[i + 2]! - z;
    radiusSq = Math.max(radiusSq, dx * dx + dy * dy + dz * dz);
  }
  return { data, ...surface, sphere: [x, y, z, Math.sqrt(radiusSq)] };
}

self.onmessage = ({ data: request }: MessageEvent<MeshGeometryRequest>) => {
  try {
    const result = prepare(request);
    const transfer = result.edges ? [result.data, result.edges.lines.buffer, result.edges.kerbLines.buffer] : [result.data, result.normals!.buffer];
    self.postMessage(result satisfies MeshGeometryReply, transfer);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies MeshGeometryReply);
  }
};

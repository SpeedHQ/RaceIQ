import { venueEdges, type EdgeRange, type VenueEdges } from "./venue-edges";

type Span = [offset: number, length: number];
declare const self: Worker;

export type MeshGeometryRequest = {
  data: ArrayBuffer;
  offset: number;
  positions: Span;
  indices: Span;
  indexBytes: 2 | 4;
  ranges: EdgeRange[];
};
export type MeshGeometry = VenueEdges & {
  data: ArrayBuffer;
  sphere: [x: number, y: number, z: number, radius: number];
};
export type MeshGeometryReply = MeshGeometry | { error: string };

function prepare({ data, offset, positions: [p, vertices], indices: [i, corners], indexBytes, ranges }: MeshGeometryRequest): MeshGeometry {
  const positions = new Float32Array(data, offset + p, vertices);
  const indices = indexBytes === 2 ? new Uint16Array(data, offset + i, corners) : new Uint32Array(data, offset + i, corners);
  const edges = venueEdges(positions, indices, ranges);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
  }
  if (!positions.length) return { data, ...edges, sphere: [0, 0, 0, 0] };
  const x = (minX + maxX) * 0.5, y = (minY + maxY) * 0.5, z = (minZ + maxZ) * 0.5;
  let radiusSq = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i]! - x, dy = positions[i + 1]! - y, dz = positions[i + 2]! - z;
    radiusSq = Math.max(radiusSq, dx * dx + dy * dy + dz * dz);
  }
  return { data, ...edges, sphere: [x, y, z, Math.sqrt(radiusSq)] };
}

self.onmessage = ({ data: request }: MessageEvent<MeshGeometryRequest>) => {
  try {
    const result = prepare(request);
    self.postMessage(result satisfies MeshGeometryReply, [result.data, result.lines.buffer, result.kerbLines.buffer]);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies MeshGeometryReply);
  }
};

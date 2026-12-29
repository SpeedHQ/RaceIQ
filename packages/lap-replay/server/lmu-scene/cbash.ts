const TRIANGLE_BYTES = 24;
const VERTEX_BYTES = 54;
const GRID_OFFSET = 8;
const GRID_CELLS_PER_WORD = 16;
/** First format version whose grid is followed by two checksum words instead of one. */
const TWO_CHECKSUM_VERSION = 1238;
const MAX_SURFACES = 65536;

interface CollisionSurface {
  mesh: string;
  material: string;
}

export interface CollisionMesh {
  surfaces: CollisionSurface[];
  triangleCount: number;
  vertexCount: number;
  /** Vertex `corner` (0 to 2) of a triangle. */
  vertex(triangle: number, corner: number): number;
  surface(triangle: number): number;
  /** Coordinate `axis` (0 to 2) of a vertex, in metres in the game's world frame. */
  position(vertex: number, axis: number): number;
}

/** Parse a layout's collision mesh: surface names, then triangles, then vertices. */
export function parseCollisionMesh(bytes: Buffer): CollisionMesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const gridBytes = Math.ceil((view.getUint32(4, true) + 1) / GRID_CELLS_PER_WORD) * 4;
  let offset = GRID_OFFSET + gridBytes + (view.getUint32(0, true) >= TWO_CHECKSUM_VERSION ? 8 : 4);
  const surfaceCount = view.getUint32(offset, true);
  offset += 4;
  if (surfaceCount === 0 || surfaceCount > MAX_SURFACES) throw new Error("Invalid collision surface count");
  const name = () => {
    const end = bytes.indexOf(0, offset);
    if (end < 0 || end - offset > 255) throw new Error("Invalid collision surface name");
    const value = bytes.toString("latin1", offset, end);
    offset = end + 1;
    return value;
  };
  const surfaces: CollisionSurface[] = [];
  for (let i = 0; i < surfaceCount; i++) {
    const mesh = name();
    name();
    surfaces.push({ mesh, material: name() });
  }
  const triangleCount = view.getUint32(offset, true);
  const triangles = offset + 4;
  const vertexHeader = triangles + triangleCount * TRIANGLE_BYTES;
  if (triangleCount === 0 || vertexHeader + 4 > bytes.length) throw new Error("Invalid collision triangle count");
  const vertexCount = view.getUint32(vertexHeader, true);
  const vertices = vertexHeader + 4;
  if (vertexCount === 0 || vertices + vertexCount * VERTEX_BYTES > bytes.length) throw new Error("Invalid collision vertex count");
  return {
    surfaces,
    triangleCount,
    vertexCount,
    vertex(triangle, corner) {
      const index = view.getUint32(triangles + triangle * TRIANGLE_BYTES + corner * 4, true);
      if (index >= vertexCount) throw new Error("Invalid collision vertex index");
      return index;
    },
    surface(triangle) {
      const index = view.getUint16(triangles + triangle * TRIANGLE_BYTES + 16, true);
      if (index >= surfaceCount) throw new Error("Invalid collision surface index");
      return index;
    },
    position(vertex, axis) {
      const value = view.getFloat64(vertices + vertex * VERTEX_BYTES + axis * 8, true);
      if (!(Math.abs(value) < 100_000)) throw new Error("Invalid collision vertex position");
      return value;
    },
  };
}

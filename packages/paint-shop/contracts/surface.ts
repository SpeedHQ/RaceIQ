/** The paintable triangles of one car in metres: +X forward, +Y up, +Z the car's right. */
export interface PaintSurface {
  /** Nine numbers per triangle. */
  positions: Float32Array;
  normals: Float32Array;
  /** Six numbers per triangle, in the livery sheet. */
  uvs: Float32Array;
  min: Vec3;
  max: Vec3;
}

export type Vec3 = readonly [x: number, y: number, z: number];

interface GltfAccessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }
interface GltfPrimitive { attributes: Record<string, number>; indices: number; extras?: { paintSlot?: string; paintTexCoord?: number } }
interface Gltf {
  nodes: { mesh: number; translation?: number[] }[];
  meshes: { primitives: GltfPrimitive[] }[];
  accessors: GltfAccessor[];
  bufferViews: { byteOffset?: number; byteLength: number }[];
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3 };

function accessorReader(gltf: Gltf, binary: Uint8Array) {
  return <T extends Float32Array | Uint32Array>(index: number, type: new (buffer: ArrayBuffer) => T): T => {
    const accessor = gltf.accessors[index]!;
    const start = (gltf.bufferViews[accessor.bufferView]!.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const bytes = new Uint8Array(accessor.count * COMPONENTS[accessor.type]! * 4);
    bytes.set(binary.subarray(start, start + bytes.length));
    return new type(bytes.buffer);
  };
}

/** Reads the paint slots from a full-detail EVO car GLB; undefined when the car has none. */
export function readPaintSurface(glb: Uint8Array): PaintSurface | undefined {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Gltf;
  const read = accessorReader(gltf, glb.subarray(28 + jsonLength));
  const node = gltf.nodes[0]!;
  const [tx, ty, tz] = (node.translation ?? [0, 0, 0]) as [number, number, number];
  const painted = gltf.meshes[node.mesh]!.primitives.filter(primitive => primitive.extras?.paintSlot);
  if (!painted.length) return;

  const indices = painted.map(primitive => read(primitive.indices, Uint32Array));
  const corners = indices.reduce((total, list) => total + list.length, 0);
  const positions = new Float32Array(corners * 3);
  const normals = new Float32Array(corners * 3);
  const uvs = new Float32Array(corners * 2);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let corner = 0;
  painted.forEach((primitive, part) => {
    const position = read(primitive.attributes.POSITION!, Float32Array);
    const normal = read(primitive.attributes.NORMAL!, Float32Array);
    const uv = read(primitive.attributes[`TEXCOORD_${primitive.extras!.paintTexCoord}`]!, Float32Array);
    for (const index of indices[part]!) {
      // The body node turns EVO's +Z forward into +X forward.
      const point: Vec3 = [position[index * 3 + 2]! + tx, position[index * 3 + 1]! + ty, -position[index * 3]! + tz];
      positions.set(point, corner * 3);
      normals.set([normal[index * 3 + 2]!, normal[index * 3 + 1]!, -normal[index * 3]!], corner * 3);
      uvs[corner * 2] = uv[index * 2]!;
      uvs[corner * 2 + 1] = uv[index * 2 + 1]!;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis]!, point[axis]!);
        max[axis] = Math.max(max[axis]!, point[axis]!);
      }
      corner++;
    }
  });
  return { positions, normals, uvs, min, max };
}

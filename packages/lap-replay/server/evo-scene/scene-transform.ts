import { fields } from "./scene-wire";

type Vec3 = [number, number, number];
const zero: Vec3 = [0, 0, 0];
const unit: Vec3 = [1, 1, 1];
export type Matrix = Float64Array;
export const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export function matrix(out: Matrix, x: number, y: number, z: number, rx: number, ry: number, rz: number, kx: number, ky: number, kz: number) {
  const rad = Math.PI / 180;
  const cx = Math.cos(rx * rad), sx = Math.sin(rx * rad);
  const cy = Math.cos(ry * rad), sy = Math.sin(ry * rad);
  const cz = Math.cos(rz * rad), sz = Math.sin(rz * rad);
  // EVO uses Y-up, right-handed world coordinates. Apply X, then Y, then Z.
  out[0] = cz * cy * kx; out[1] = sz * cy * kx; out[2] = -sy * kx; out[3] = 0;
  out[4] = (cz * sy * sx - sz * cx) * ky; out[5] = (sz * sy * sx + cz * cx) * ky; out[6] = cy * sx * ky; out[7] = 0;
  out[8] = (cz * sy * cx + sz * sx) * kz; out[9] = (sz * sy * cx - cz * sx) * kz; out[10] = cy * cx * kz; out[11] = 0;
  out[12] = x; out[13] = y; out[14] = z; out[15] = 1;
}

export function transform(data: Buffer | undefined): Matrix {
  if (!data) return identity;
  let position = zero, rotation = zero, scale = unit;
  for (const [field, xyz] of fields(data, 2, 1, 2, 3)) {
    const vector: Vec3 = field === 3 ? [1, 1, 1] : [0, 0, 0];
    for (const [axis, value] of fields(xyz, 5, 1, 2, 3)) vector[axis - 1] = value.readFloatLE();
    if (field === 1) position = vector;
    if (field === 2) rotation = vector;
    if (field === 3) scale = vector;
  }
  if (position.every(value => value === 0) && rotation.every(value => value === 0) && scale.every(value => value === 1)) return identity;
  const result = new Float64Array(16);
  matrix(result, ...position, ...rotation, ...scale);
  return result;
}

export function compose(parent: Matrix, local: Matrix): Matrix {
  if (parent === identity) return local;
  if (local === identity) return parent;
  const result = new Float64Array(16);
  for (let col = 0; col < 16; col += 4) {
    for (let row = 0; row < 3; row++) {
      result[col + row] = parent[row]! * local[col]! + parent[row + 4]! * local[col + 1]! +
        parent[row + 8]! * local[col + 2]! + parent[row + 12]! * local[col + 3]!;
    }
  }
  result[15] = 1;
  return result;
}

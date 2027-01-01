import { field, installedCar, uint, writeKspkg } from "@raceiq/lap-replay/test-support/evo-install";

const floats = (values: readonly number[]) => Buffer.from(new Float32Array(values).buffer);
const point = ([x, y, z]: readonly number[]) => Buffer.concat([x!, y!, z!].map((value, index) => Buffer.concat([Buffer.from(uint((index + 1) * 8 + 5)), floats([value])])));

const MIN = [-1, 0, -2];
const MAX = [1, 1, 2];

/** Each panel: its outward axis, the two axes across it, the direction it faces and its span along the second axis. Both sides split mid-car, so art there crosses a texture seam. */
const PANELS = [
  [0, 1, 2, -1, 0, 0.5], [0, 1, 2, -1, 0.5, 1], [0, 1, 2, 1, 0, 0.5], [0, 1, 2, 1, 0.5, 1],
  [1, 0, 2, 1, 0, 1], [1, 0, 2, -1, 0, 1], [2, 0, 1, -1, 0, 1], [2, 0, 1, 1, 0, 1],
] as const;

/** A closed box in the game's axes, +Z forward, with one livery island per panel. */
function paintedBody(): Buffer {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  PANELS.forEach(([axis, across, up, direction, from, to], panel) => {
    const first = positions.length / 3;
    for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      const corner = [0, 0, 0];
      corner[axis] = direction < 0 ? MIN[axis]! : MAX[axis]!;
      corner[across] = s ? MAX[across]! : MIN[across]!;
      corner[up] = MIN[up]! + (MAX[up]! - MIN[up]!) * (t ? to : from);
      positions.push(...corner);
      normals.push(...[0, 1, 2].map((index) => (index === axis ? direction : 0)));
      uvs.push((panel % 4 + 0.05 + s * 0.9) / 4, (Math.floor(panel / 4) + 0.05 + t * 0.9) / 2);
    }
    // Across and up span the face counter-clockwise only when they follow the axis order.
    const outward = (axis === 1 ? -1 : 1) === direction;
    for (const offset of outward ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) indices.push(first + offset);
  });
  return Buffer.concat([
    field(5, Buffer.concat([
      field(4, Buffer.concat([Buffer.from([24, ...uint(indices.length)]), field(4, "EXT_SKIN.material")])),
      field(5, floats(positions)),
      field(6, floats(normals)),
      field(7, floats(uvs)),
      field(11, Buffer.from(indices.flatMap(uint))),
      field(17, point(MIN)), field(18, point(MAX)),
    ])),
    field(6, point(MIN)), field(7, point(MAX)),
  ]);
}

/** Writes a game package with one paintable car. */
export function writePaintedInstall(file: string, model: string, name: string): void {
  const files = { ...installedCar(model, name), [`content\\cars\\ks_${model}\\meshes\\${model}_exterior.mesh`]: paintedBody() };
  writeKspkg(file, Object.keys(files).map((path) => ({ path })), (path) => files[path]!);
}

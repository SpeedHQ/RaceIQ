import type { EvoSceneArchive } from "../evo-scene-install";
import { block, fields } from "./scene-wire";
import { compose } from "./scene-transform";

type Point = [number, number, number];
const matrixFields = [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15];

function tire(archive: EvoSceneArchive, car: Buffer, field: number) {
  try {
    const path = block(car, field)?.toString();
    if (!path || !/\.tyre$/i.test(path) || !archive.exists(path)) return;
    const dimensions = block(archive.read(path), 3);
    if (!dimensions) return;
    let width = 0, radius = 0;
    for (const [key, value] of fields(dimensions, 5, 1, 2)) {
      if (key === 1) width = value.readFloatLE();
      else radius = value.readFloatLE();
    }
    if (width >= 0.09 && width <= 0.65 && radius >= 0.18 && radius <= 0.55) return { width, radius };
  } catch { /* Keep the configured tire when optional data is unreadable. */ }
}

function wheelPositions(mesh: Buffer, wheelbase: number): Point[] | undefined {
  try {
    const lod = block(mesh, 5);
    if (!lod) return;
    const bones = new Map<string, Buffer>();
    for (const [, bone] of fields(lod, 2, 12)) {
      const name = block(bone, 1)?.toString().toUpperCase();
      if (name) bones.set(name, bone);
    }
    function bind(name: string, depth = 0): Float64Array | undefined {
      const bone = bones.get(name);
      if (!bone || depth > 16) return;
      const packed = block(bone, 3);
      if (!packed) return;
      const local = new Float64Array(16);
      local[15] = 1;
      for (const [key, value] of fields(packed, 5, ...matrixFields)) local[key - 1] = value.readFloatLE();
      if (!local.every(Number.isFinite)) return;
      const parent = block(bone, 2)?.toString().toUpperCase();
      if (!parent) return local;
      const basis = bind(parent, depth + 1);
      return basis && compose(basis, local);
    }
    const points: Point[] = [];
    for (const corner of ["LF", "RF", "LR", "RR"]) {
      const world = bind(`TYRE_${corner}`) ?? bind(`WHEEL_${corner}`);
      if (!world) return;
      points.push([world[14]!, world[13]!, -world[12]!]);
    }
    const [fl, fr, rl, rr] = points as [Point, Point, Point, Point];
    if (!points.every(p => p.every(v => Number.isFinite(v) && Math.abs(v) < 4)) ||
      !(fl[2] < fr[2] && rl[2] < rr[2]) || Math.abs((fl[0] + fr[0] - rl[0] - rr[0]) / 2 - wheelbase) > 0.15) return;
    return points;
  } catch { /* Retain the legacy placement for unrecognized bind data. */ }
}

export function evoCarWheels(archive: EvoSceneArchive, car: Buffer, mesh: Buffer, wheelbase: number) {
  const front = tire(archive, car, 10), rear = tire(archive, car, 11);
  const points = front && rear ? wheelPositions(mesh, wheelbase) : undefined;
  const sizes = { frontTireRadius: front?.radius, rearTireRadius: rear?.radius, frontTireWidth: front?.width, rearTireWidth: rear?.width };
  if (!points || !front || !rear) return { sizes };
  const x = -points.reduce((sum, point) => sum + point[0], 0) / 4;
  const ground = Math.min(...points.map((point, i) => point[1] - (i < 2 ? front.radius : rear.radius)));
  const y = -0.33 - ground;
  const translation: Point = [x, y, 0];
  const wheelCenters = points.map(([px, py, pz]): Point => [px + x, py + y, pz]);
  return { sizes, translation, wheelCenters };
}

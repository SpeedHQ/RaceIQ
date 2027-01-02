import type { Vec3 } from "../../contracts";

const SHEET_COLUMNS = 4;
const SHEET_ROWS = 3;
const GAP = 0.02;

interface Panel { normal: Vec3; corners: readonly [Vec3, Vec3, Vec3, Vec3] }
type Range = readonly [from: number, to: number];

const left = ([rear, front]: Range, [low, high]: Range, half: number): Panel =>
  ({ normal: [0, 0, -1], corners: [[front, low, -half], [rear, low, -half], [rear, high, -half], [front, high, -half]] });
const upright = ([rear, front]: Range, [low, high]: Range, half: number): Panel[] => [
  { normal: [0, 0, 1], corners: [[rear, low, half], [front, low, half], [front, high, half], [rear, high, half]] },
  { normal: [0, 1, 0], corners: [[rear, high, half], [front, high, half], [front, high, -half], [rear, high, -half]] },
  { normal: [1, 0, 0], corners: [[front, low, half], [front, low, -half], [front, high, -half], [front, high, half]] },
  { normal: [-1, 0, 0], corners: [[rear, low, -half], [rear, low, half], [rear, high, half], [rear, high, -half]] },
];

const BODY: Range = [0, 1];
const CABIN: Range = [1, 1.2];
const CABIN_LENGTH: Range = [-0.6, 0.4];

/**
 * A closed box body, 4 m long and 1.8 m wide, with a low cabin up to 1.2 m, so the top corners of its bounds are empty.
 * The left door is split at the middle of the car into two panels.
 */
const PANELS: readonly Panel[] = [
  left([0, 2], BODY, 0.9),
  left([-2, 0], BODY, 0.9),
  ...upright([-2, 2], BODY, 0.9),
  { normal: [0, -1, 0], corners: [[-2, 0, -0.9], [2, 0, -0.9], [2, 0, 0.9], [-2, 0, 0.9]] },
  left(CABIN_LENGTH, CABIN, 0.7),
  ...upright(CABIN_LENGTH, CABIN, 0.7),
];
const RIGHT_SIDE = 2;

interface SyntheticCar {
  /** False leaves out the paint slot, like a car whose body cannot be painted. */
  paintable?: boolean;
  /** The right side reuses the front half of the left side's area of the livery sheet. */
  repeatsSheet?: boolean;
}

/** The sheet area of a panel, one cell of the sheet with a gap around it. */
function island(panel: number): [number, number][] {
  const start = panel % SHEET_COLUMNS / SHEET_COLUMNS + GAP;
  const top = Math.floor(panel / SHEET_COLUMNS) / SHEET_ROWS + GAP;
  const end = start + 1 / SHEET_COLUMNS - GAP * 2;
  const bottom = top + 1 / SHEET_ROWS - GAP * 2;
  return [[start, bottom], [end, bottom], [end, top], [start, top]];
}

/** Turns a point from +X forward into the GLB's own +Z forward, which the body node turns back. */
const authored = ([x, y, z]: Vec3) => [-z, y, x];

function bounds(points: number[][]) {
  const extent = (pick: (...values: number[]) => number) => [0, 1, 2].map(axis => pick(...points.map(point => point[axis]!)));
  return { min: extent(Math.min), max: extent(Math.max) };
}

/** A small full-detail EVO car GLB that `readPaintSurface` and three.js both read. */
export function syntheticCarGlb({ paintable = true, repeatsSheet = false }: SyntheticCar = {}): Uint8Array<ArrayBuffer> {
  const points = PANELS.flatMap(({ corners }) => corners.map(authored));
  const normals = PANELS.flatMap(({ normal }) => Array.from({ length: 4 }, () => authored(normal)));
  const uvs = PANELS.flatMap((_, panel) => island(repeatsSheet && panel === RIGHT_SIDE ? 0 : panel));
  const indices = PANELS.flatMap((_, panel) => [0, 1, 2, 0, 2, 3].map(corner => panel * 4 + corner));
  const buffers = [new Float32Array(points.flat()), new Float32Array(normals.flat()), new Float32Array(uvs.flat()), new Uint32Array(indices)];

  let offset = 0;
  const bufferViews = buffers.map(({ byteLength }, index) => {
    const view = { buffer: 0, byteOffset: offset, byteLength, target: index === 3 ? 34963 : 34962 };
    offset += byteLength;
    return view;
  });
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] }],
    meshes: [{ primitives: [{
      attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3,
      ...(paintable && { extras: { paintSlot: "EXT_SKIN", paintTexCoord: 0 } }),
    }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: points.length, type: "VEC3", ...bounds(points) },
      { bufferView: 1, componentType: 5126, count: normals.length, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: uvs.length, type: "VEC2" },
      { bufferView: 3, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
    bufferViews, buffers: [{ byteLength: offset }],
  }));

  const jsonLength = Math.ceil(json.length / 4) * 4;
  const glb = new Uint8Array(28 + jsonLength + offset);
  const view = new DataView(glb.buffer);
  const header = [0x46546c67, 2, glb.length, jsonLength, 0x4e4f534a];
  header.forEach((value, index) => view.setUint32(index * 4, value, true));
  glb.fill(0x20, 20, 20 + jsonLength);
  glb.set(json, 20);
  view.setUint32(20 + jsonLength, offset, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true);
  buffers.forEach((buffer, index) => glb.set(new Uint8Array(buffer.buffer), 28 + jsonLength + bufferViews[index]!.byteOffset));
  return glb;
}

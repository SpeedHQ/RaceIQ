import { expect, test } from "bun:test";
import { decodeF1Terrain } from "../../server/f1-scene-geometry";

const terrain = "eaid://example/mexico_terrain.idf?context=render";
const index = "eaid://example/mexico_terrain.idf?lod=0&ib=0";
const vertex = "eaid://example/mexico_terrain.idf?lod=0&vb=0";
const material = "eaid://example/mex_track_a.material";

function fixture(stride: number) {
  const header = Buffer.alloc(16);
  for (let field = 0; field < 4; field++) header.writeUInt32LE(1, field * 4);
  const tile = Buffer.alloc(16);
  tile.writeUInt32LE(1);
  const draw = Buffer.alloc(16);
  draw.writeUInt32LE(3, 0);
  draw.writeUInt32LE(3, 4);
  draw.writeUInt32LE(2, 8);
  const strides = Buffer.alloc(4);
  strides.writeUInt32LE(stride);
  const referenceTable = Buffer.alloc(12);
  referenceTable.writeUInt32LE(Buffer.byteLength(index) + 1, 4);
  referenceTable.writeUInt32LE(Buffer.byteLength(index) + Buffer.byteLength(vertex) + 2, 8);
  const terrainRes = Buffer.concat([
    header, Buffer.alloc(48), tile, draw, Buffer.alloc(4), Buffer.alloc(32), strides, Buffer.alloc(8),
    referenceTable, Buffer.from(`${index}\0${vertex}\0${material}\0`),
  ]);
  const indexData = Buffer.alloc(12);
  [0, 0, 0, 2, 0, 1].forEach((value, i) => indexData.writeUInt16LE(value, 2 * i));
  const positionData = Buffer.alloc(60);
  [0, 0, 0, 0, 0, 0, -23, 4, 7, -22, 5, 8, -21, 6, 9]
    .forEach((value, i) => positionData.writeFloatLE(value, 4 * i));
  const payloads = new Map([[terrain, terrainRes], [index, indexData], [vertex, positionData]]);
  return (name: string) => Promise.resolve(payloads.get(name));
}

test("F1 terrain draws use authored index ranges, base vertices, and native XYZ", async () => {
  const [mesh] = await decodeF1Terrain(terrain, fixture(12));
  expect(mesh?.kind).toBe("road");
  expect(mesh?.positions).toEqual(new Float32Array([-21, 6, 9, -23, 4, 7, -22, 5, 8]));
  expect(mesh?.indices).toEqual(new Uint32Array([0, 1, 2]));
  await expect(decodeF1Terrain(terrain, fixture(16))).rejects.toThrow("Unsupported F1 terrain position stream");
});

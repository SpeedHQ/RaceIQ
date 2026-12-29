import { expect, test } from "bun:test";
import type { F1SceneMesh } from "../../server/f1-scene-geometry";
import { loadF1Scenery } from "../../server/f1-scene-scenery";
import { F1TrackCorridor } from "../../server/f1-track-corridor";
import { corridorMesh } from "../support/f1-corridor-mesh";

const layer = "eaid://scenery/layer.inst";
const post = "eaid://scenery/post.idf";
const near = "eaid://scenery/near.material";
const far = "eaid://scenery/far.material";
const drsZone = "eaid://environment_package/core_assets/ui/materials/drs.material";
const lod = (model: string, level: number) => `${model}?lod=${level}&mesh`;

function words(...values: number[]): Buffer {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => data.writeUInt32LE(value >>> 0, 4 * i));
  return data;
}

function floats(...values: number[]): Buffer {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => data.writeFloatLE(value, 4 * i));
  return data;
}

function halves(...values: number[]): Buffer {
  const data = Buffer.alloc(2 * values.length);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  values.forEach((value, i) => view.setFloat16(2 * i, value, true));
  return data;
}

const placed = (x: number, z: number, scaleX = 1) => [scaleX, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1];

interface Prop { model: string; name: string; binding?: string; transform?: number[] }

function instanceLayer(props: Prop[]): Buffer {
  const pointer = 0x80000000;
  const chunks = [Buffer.alloc(16)];
  let size = 16;
  const add = (...parts: Buffer[]) => {
    const at = size;
    chunks.push(...parts);
    for (const part of parts) size += part.length;
    return at;
  };
  let strings = Buffer.alloc(0);
  const text = (value: string) => {
    const at = strings.length;
    strings = Buffer.concat([strings, Buffer.from([value.length]), Buffer.from(`${value}\0`)]);
    return at;
  };
  const dictionary = (fields: Record<string, number | undefined>) => {
    const entries = Object.entries(fields).flatMap(([key, value]) => value === undefined ? [] : [words(text(key), value, 0)]);
    return pointer + add(Buffer.from("!idi"), words(entries.length), ...entries);
  };
  const transforms: number[][] = [];
  const instances = props.map(({ model, name, binding, transform }) => dictionary({
    name: text(name),
    overrides: dictionary({
      Model: dictionary({ model: text(`${model}?context=render`), "mat binding": binding === undefined ? undefined : text(binding) }),
      WorldObject: transform && dictionary({ transform: 0x1000000 + transforms.push(transform) - 1 }),
    }),
  }));
  const root = dictionary({ instances: pointer + add(Buffer.from("!ili"), words(instances.length, ...instances)) });
  const matrices = add(Buffer.from("!vbimat4"), words(transforms.length, 64), floats(...transforms.flat()));
  const stringTable = add(Buffer.from("!sbi"), words(strings.length), strings);
  const values = add(Buffer.from("!vca"), words(2, stringTable, matrices));
  const data = Buffer.concat(chunks);
  data.write("!pkgINST", 0, "ascii");
  data.writeUInt32LE(root, 8);
  data.writeUInt32LE(values, 12);
  return data;
}

function modelResource(meshes: string[]): Buffer {
  const nodeTable = 64 + 8 * meshes.length;
  const data = Buffer.alloc(nodeTable + 120);
  data.writeUInt32LE(meshes.length, 0);
  data.writeUInt32LE(1, 4);
  floats(0, 0, 0, 4, 1, 4).copy(data, 36);
  floats(...placed(0, 0)).copy(data, nodeTable + 48);
  return Buffer.concat([data, Buffer.from(`${meshes.join("\0")}\0`)]);
}

interface Draw { start: number; count: number; base: number; slot: string }

/** A mesh with one float3 position buffer and one half2 UV buffer. */
function meshResource(name: string, draws: Draw[]): Buffer {
  const head = Buffer.alloc(60 + 88 * draws.length);
  const vertexUris = Buffer.from(`${name}&vb=0\0${name}&vb=1\0`);
  const indexUri = Buffer.from(`${name}&ib=0\0`);
  const slots = Buffer.from(`${draws.map(draw => draw.slot).join("\0")}\0`);
  const elements = Buffer.concat([words(0, 0, 1, 0, 47), words(0, 0, 5, 0, 29)]);
  const indexReference = head.length + vertexUris.length;
  const slotTable = indexReference + indexUri.length;
  const elementTable = slotTable + slots.length;
  words(draws.length, 2, 1).copy(head, 0);
  words(head.length - 76, indexReference - 76, slotTable - 76, elementTable - 76, 2, elementTable - 76, elementTable + elements.length - 76)
    .copy(head, 20);
  head.writeUInt32LE(88 * draws.length, 52);
  let slotOffset = 0;
  draws.forEach(({ start, count, base, slot }, i) => {
    const at = 60 + 88 * i;
    words(2, 4, 2, start, count, base).copy(head, at + 16);
    head.writeUInt32LE(slotOffset, at + 64);
    words(0, 1).copy(head, at + 72);
    slotOffset += slot.length + 1;
  });
  return Buffer.concat([head, vertexUris, indexUri, slots, elements, words(1, 0, 1, 1)]);
}

function meshFiles(name: string, size = 4): [string, Buffer][] {
  const indices = Buffer.alloc(12);
  [0, 1, 2, 2, 1, 0].forEach((corner, i) => indices.writeUInt16LE(corner, 2 * i));
  return [
    [name, meshResource(name, [{ start: 0, count: 3, base: 1, slot: "front" }, { start: 3, count: 3, base: 1, slot: "back" }])],
    [`${name}&ib=0`, indices],
    [`${name}&vb=0`, floats(9, 9, 9, 0, 0, 0, size, 0, 0, 0, 0, size)],
    [`${name}&vb=1`, halves(7, 7, 0, 1, 0.5, 0.25, 1, 2)],
  ];
}

function bindingResource(slots: Record<string, string>): Buffer {
  const names = Object.keys(slots).map(slot => `${slot}\0`);
  const materials = Object.values(slots).map(material => `${material}\0`);
  const offset = (strings: string[], i: number) => strings.slice(0, i).join("").length;
  const rows = names.map((_, i) => words(offset(names, i), offset(materials, i)));
  const count = rows.length;
  return Buffer.concat([words(count, 0, 8 * count + names.join("").length), ...rows, Buffer.from(names.join("") + materials.join(""))]);
}

async function load(props: Prop[], files: [string, Buffer | Error][]) {
  const payloads = new Map<string, Buffer | Error>([
    [layer, instanceLayer(props)],
    [`${post}?model`, modelResource([lod(post, 0)])],
    ...files,
  ]);
  const reads: string[] = [];
  const meshes: F1SceneMesh[] = [];
  const corridor = new F1TrackCorridor([corridorMesh("road", [0, 0, 0, 2, 0, 0, 0, 0, 2])]);
  const omitted = await loadF1Scenery(async name => {
    reads.push(name);
    const payload = payloads.get(name);
    if (payload instanceof Error) throw payload;
    return payload;
  }, new Set([layer]), meshes, corridor);
  return { meshes, omitted, reads };
}

const triangle = new Float32Array([0, 0, 0, 4, 0, 0, 0, 0, 4]);

test("places bound instances loose or batched, flipping the winding of mirrored ones", async () => {
  const binding = "eaid://scenery/post.matbind";
  const { meshes, omitted, reads } = await load([
    { model: post, name: "loose", binding },
    { model: post, name: "moved", binding, transform: placed(10, 20) },
    { model: post, name: "mirrored", binding, transform: placed(30, 20, -1) },
    { model: post, name: "distant", binding, transform: placed(5000, 20) },
  ], [...meshFiles(lod(post, 0)), [binding, bindingResource({ front: near, back: far })]]);
  expect(omitted).toBe(0);
  expect(meshes).toEqual([{
    name: "loose", kind: "scenery", positions: triangle, indices: new Uint32Array([0, 1, 2, 2, 1, 0]),
    uvs: new Float32Array([0, 1, 0.5, 0.25, 1, 2]),
    groups: [{ start: 0, count: 3, material: near }, { start: 3, count: 3, material: far }],
  }, {
    name: "scenery:0,0", kind: "scenery",
    positions: new Float32Array([10, 0, 20, 14, 0, 20, 10, 0, 24, 30, 0, 20, 26, 0, 20, 30, 0, 24]),
    indices: new Uint32Array([0, 1, 2, 2, 1, 0, 3, 5, 4, 5, 3, 4]),
    uvs: new Float32Array([0, 1, 0.5, 0.25, 1, 2, 0, 1, 0.5, 0.25, 1, 2]),
    groups: [
      { start: 0, count: 3, material: near }, { start: 3, count: 3, material: far },
      { start: 6, count: 3, material: near }, { start: 9, count: 3, material: far },
    ],
  }]);
  const mesh = lod(post, 0);
  expect(reads).toEqual([layer, `${post}?model`, mesh, `${mesh}&ib=0`, `${mesh}&vb=0`, `${mesh}&vb=1`, binding]);
});

test("removes DRS zone triangles and skips props made only of them", async () => {
  const mixed = "eaid://scenery/mixed.matbind";
  const zone = "eaid://scenery/zone.matbind";
  const { meshes, omitted } = await load([
    { model: post, name: "zone", binding: zone },
    { model: post, name: "mixed", binding: mixed },
    { model: post, name: "unbound", binding: "eaid://scenery/missing.matbind" },
  ], [
    ...meshFiles(lod(post, 0)),
    [mixed, bindingResource({ front: drsZone, back: far })],
    [zone, bindingResource({ front: drsZone, back: drsZone })],
  ]);
  expect(omitted).toBe(0);
  expect(meshes.map(({ name, indices, groups }) => ({ name, indices: [...indices], groups }))).toEqual([
    { name: "mixed", indices: [2, 1, 0], groups: [{ start: 0, count: 3, material: far }] },
    { name: "unbound", indices: [0, 1, 2, 2, 1, 0], groups: undefined },
  ]);
});

test.each([
  ["short", halves(7, 7, 0, 1)],
  ["non-finite", halves(7, 7, 0, 1, Infinity, 0.25, 1, 2)],
  ["unreadable", new Error("Unreadable fragment")],
] as const)("keeps the geometry of a mesh with a %s UV buffer", async (_, uvs) => {
  const { meshes, omitted } = await load(
    [{ model: post, name: "moved", transform: placed(0, 0, 1).with(13, 2) }],
    [...meshFiles(lod(post, 0)), [`${lod(post, 0)}&vb=1`, uvs]],
  );
  expect(omitted).toBe(0);
  expect(meshes).toHaveLength(1);
  expect(meshes[0]).toMatchObject({ name: "scenery:0,0:plain", uvs: undefined });
  expect(meshes[0]?.positions).toEqual(new Float32Array([0, 2, 0, 4, 2, 0, 0, 2, 4]));
});

test("uses the coarsest LOD for repeated props and falls back past an invalid one", async () => {
  const fine = lod(post, 0);
  const coarse = lod(post, 1);
  const files: [string, Buffer][] = [[`${post}?model`, modelResource([fine, coarse])], ...meshFiles(fine), ...meshFiles(coarse, 8)];
  const props = (count: number) => Array.from({ length: count }, (_, i) => ({ model: post, name: `post ${i}` }));
  const width = ({ meshes }: { meshes: F1SceneMesh[] }) => [...new Set(meshes.map(mesh => mesh.positions[3]))];

  expect(width(await load(props(10), files))).toEqual([4]);
  expect(width(await load(props(11), files))).toEqual([8]);
  const invalid = floats(9, 9, 9, 0, 0, 0, 4, NaN, 0, 0, 0, 4);
  expect(width(await load(props(1), [...files, [`${fine}&vb=0`, invalid]]))).toEqual([8]);
  const none = await load(props(3), [...files, [`${fine}&vb=0`, invalid], [coarse, Buffer.alloc(8)]]);
  expect(none).toMatchObject({ meshes: [], omitted: 3 });
});

test("batches trees apart from other props in the same cell", async () => {
  const tree = "eaid://scenery/speedtree/oak.idf";
  const { meshes } = await load([
    { model: post, name: "post", transform: placed(10, 20) },
    { model: tree, name: "oak", transform: placed(10, 20) },
  ], [...meshFiles(lod(post, 0)), [`${tree}?model`, modelResource([lod(tree, 0)])], ...meshFiles(lod(tree, 0))]);
  expect(meshes.map(({ name, tree: isTree }) => [name, isTree])).toEqual([["scenery:0,0", undefined], ["scenery:0,0:tree", true]]);
});

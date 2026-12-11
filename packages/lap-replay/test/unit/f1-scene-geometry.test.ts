import { expect, test } from "bun:test";
import * as THREE from "three";
import { loadVenue, streamVenue, type VenueStyle } from "@raceiq/scene-3d/rendering/evo-venue-stream";
import { packet, type EvoSceneResources } from "../../server/evo-scene-resources";
import { decodeF1Terrain, type F1SceneMesh } from "../../server/f1-scene-geometry";
import { f1SceneResources, meshBounds } from "../../server/f1-scene-resources";
import { treeModel } from "../../server/f1-scene-scenery";
import { F1TrackCorridor } from "../../server/f1-track-corridor";

const terrain = "eaid://example/mexico_terrain.idf?context=render";
const index = "eaid://example/mexico_terrain.idf?lod=0&ib=0";
const vertex = "eaid://example/mexico_terrain.idf?lod=0&vb=0";
const material = "eaid://example/mex_track_a.material";
const shaderRoot = "eaid://shader_package/";

type FixtureSurface = { name: string; uv?: 8 | 16; shader?: string; base?: number; draws?: number };

function fixture(stride: number, surfaces: FixtureSurface[] = [{ name: material }]) {
  const formats = [...new Set(surfaces.flatMap(({ uv }) => uv ? [uv] : []))];
  const drawMaterials = surfaces.flatMap(({ draws }, i) => Array<number>(draws ?? 1).fill(i));
  const header = Buffer.alloc(16);
  [1, surfaces.length, drawMaterials.length, 1 + formats.length]
    .forEach((value, field) => header.writeUInt32LE(value, field * 4));
  const tile = Buffer.alloc(16);
  tile.writeUInt32LE(drawMaterials.length);
  const draws = Buffer.alloc(16 * drawMaterials.length);
  const drawTable = Buffer.alloc(4 * drawMaterials.length);
  const indexData = Buffer.alloc(6 * (1 + drawMaterials.length));
  for (const [i, surface] of drawMaterials.entries()) {
    const start = 3 + i * 3;
    draws.writeUInt32LE(start, i * 16);
    draws.writeUInt32LE(3, i * 16 + 4);
    draws.writeUInt32LE(surfaces[surface]!.base ?? 2, i * 16 + 8);
    drawTable.writeUInt32LE(surface, i * 4);
    [2, 0, 1].forEach((corner, j) => indexData.writeUInt16LE(corner, 2 * (start + j)));
  }
  const strides = Buffer.alloc(4 * (1 + formats.length));
  [stride, ...formats].forEach((value, i) => strides.writeUInt32LE(value, i * 4));
  const refs = [index, vertex, ...formats.map(uv => `${vertex}-uv${uv}`), ...surfaces.map(({ name }) => name)];
  const names = Buffer.from(refs.join("\0") + "\0");
  const referenceTable = Buffer.alloc(4 * refs.length);
  let offset = 0;
  refs.forEach((name, i) => {
    referenceTable.writeUInt32LE(offset, 4 * i);
    offset += Buffer.byteLength(name) + 1;
  });
  const bindings = Buffer.alloc(32 * surfaces.length, 0xff);
  for (const [i, { uv }] of surfaces.entries()) {
    bindings.writeUInt32LE(0, i * 32);
    if (uv) bindings.writeUInt32LE(1 + formats.indexOf(uv), i * 32 + (uv === 16 ? 16 : 12));
  }
  const terrainRes = Buffer.concat([
    header, Buffer.alloc(48), tile, draws, drawTable, bindings, strides, Buffer.alloc(8), referenceTable, names,
  ]);
  const positionData = Buffer.alloc(96);
  [0, 0, 0, 0, 0, 0, -23, 4, 7, -22, 5, 8, -21, 6, 9, 101, 0, 101, 102, 0, 101, 101, 0, 102]
    .forEach((value, i) => positionData.writeFloatLE(value, 4 * i));
  const payloads = new Map([[terrain, terrainRes], [index, indexData], [vertex, positionData]]);
  for (const uv of formats) {
    const coords = Buffer.alloc(8 * uv);
    const view = new DataView(coords.buffer, coords.byteOffset, coords.byteLength);
    for (let i = 0; i < 8; i++) {
      if (uv === 16) {
        view.setFloat32(i * uv, i / 4, true);
        view.setFloat32(i * uv + 4, 3 - i, true);
      } else {
        view.setFloat16(i * uv, i / 4, true);
        view.setFloat16(i * uv + 2, 3 - i, true);
      }
    }
    payloads.set(`${vertex}-uv${uv}`, coords);
  }
  for (const { name, shader } of surfaces) {
    if (!shader) continue;
    const bytes = Buffer.from(`${shaderRoot}${shader}\0`);
    const header = Buffer.alloc(32);
    header.writeUInt32LE(bytes.length, 16);
    payloads.set(name, Buffer.concat([header, bytes]));
  }
  return (name: string) => Promise.resolve(payloads.get(name));
}

test("F1 terrain draws use authored index ranges, base vertices, and native XYZ", async () => {
  const [mesh] = await decodeF1Terrain(terrain, fixture(12));
  expect(mesh?.kind).toBe("road");
  expect(mesh?.positions).toEqual(new Float32Array([-21, 6, 9, -23, 4, 7, -22, 5, 8]));
  expect(mesh?.indices).toEqual(new Uint32Array([0, 1, 2]));
  await expect(decodeF1Terrain(terrain, fixture(16))).rejects.toThrow("Unsupported F1 terrain position stream");
});

test("terrain UVs follow remapped draw indices and retain the authored material", async () => {
  const [mesh] = await decodeF1Terrain(terrain, fixture(12, [{ name: material, uv: 16 }]));
  expect(mesh?.uvs).toEqual(new Float32Array([1, -1, 0.5, 1, 0.75, 0]));
  expect(mesh?.groups).toEqual([{ start: 0, count: 3, material }]);
});

test("authored kerbs stay resident without widening road bounds or losing UVs", async () => {
  const kerb = "eaid://example/mex_rumbles.material";
  const bareRoad = "eaid://example/mex_track_b.material";
  const turf = "eaid://example/mex_astroturf.material";
  const localShader = "track_surface/track_local.nefx2";
  const meshes = await decodeF1Terrain(terrain, fixture(12, [
    { name: material, uv: 16 },
    { name: bareRoad },
    { name: kerb, uv: 8, shader: localShader, base: 5 },
    { name: turf, shader: localShader },
  ]));
  expect(meshes.map(mesh => [mesh.kind, mesh.groups?.[0]?.material])).toEqual([
    ["terrain", turf], ["road", material], ["road", bareRoad], ["kerb", kerb],
  ]);
  expect(meshes[1]?.uvs).toEqual(new Float32Array([1, -1, 0.5, 1, 0.75, 0]));
  expect(meshes[2]?.uvs).toBeUndefined();
  expect(meshes[3]?.uvs).toEqual(new Float32Array([1.75, -4, 1.25, -2, 1.5, -3]));
  const { directory, resource } = f1SceneResources({
    meshes, bounds: meshes.map(mesh => meshBounds(mesh.positions)), textures: new Map(), omittedScenery: 0,
  });
  expect(directory.roadBounds).toEqual([-23, 4, 7, -21, 6, 9]);
  const data = Buffer.from(await resource("cell", "base").arrayBuffer());
  expect(data.length).toBe(3 * 72);
  expect([data.readUInt32LE(0), data.readUInt32LE(72), data.readUInt32LE(144)]).toEqual([1, 2, 3]);
  const groups = async (id: number) => {
    const packet = await resource("mesh", String(id)).arrayBuffer();
    const length = new DataView(packet).getUint32(0, true);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(packet, 4, length))).groups as { kerb?: true }[];
  };
  expect((await groups(3)).map(group => group.kerb)).toEqual([true]);
  expect((await groups(1)).some(group => "kerb" in group)).toBe(false);
});
test("F1 scenery tags speedtree models and distant tree cards as trees but not street furniture", async () => {
  const objects = "eaid://environment_package/core_assets/objects/idf/";
  expect(treeModel.test("eaid://environment_package/core_assets/speedtree/idf/st_birch/st_birch_a_03.idf?model")).toBe(true);
  expect(treeModel.test("eaid://environment_package/tracks/mexico/objects/idf/mex_billboard_speedtrees_multi.mex_distance_tree_chunk_06.idf?model")).toBe(true);
  expect(treeModel.test(`${objects}street_furniture/light_pole_a.idf?model`)).toBe(false);
  expect(treeModel.test(`${objects}barriers/fence_sports_rusty_a.idf?model`)).toBe(false);
  const meshes: F1SceneMesh[] = [
    corridorMesh("road", [0, 0, 0, 2, 0, 0, 0, 0, 2]),
    { ...corridorMesh("scenery", [0, 0, 0, 2, 0, 0, 0, 0, 2]), tree: true },
  ];
  const { resource } = f1SceneResources({ meshes, bounds: meshes.map(mesh => meshBounds(mesh.positions)), textures: new Map(), omittedScenery: 0 });
  const groups = async (id: number) => {
    const packet = await resource("mesh", String(id)).arrayBuffer();
    const length = new DataView(packet).getUint32(0, true);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(packet, 4, length))).groups as { tree?: true }[];
  };
  expect((await groups(1)).map(group => group.tree)).toEqual([true]);
  expect((await groups(0)).some(group => "tree" in group)).toBe(false);
});

test("only exact unsupported overlay shaders are omitted and authored paint remains", async () => {
  const paint = "eaid://example/mex_line_a.material";
  const detritus = "eaid://example/obscure_overlay.material";
  const skid = "eaid://example/another_overlay.material";
  const ground = "eaid://example/decal_mesh_detritus_02.material";
  const read = fixture(12, [
    { name: material, uv: 16 },
    { name: detritus, uv: 16, shader: "terrain_shader/terrain_detritus_4x.nefx2", draws: 2 },
    { name: skid, uv: 16, shader: "track_blend/track_blend.nefx2" },
    { name: paint, uv: 16, shader: "track/ts_painted_line.nefx2" },
    { name: ground, shader: "terrain_shader/terrain_single.nefx2" },
  ]);
  let materialReads = 0;
  const meshes = await decodeF1Terrain(terrain, (name, type) => {
    if (type === "GfxMaterialRes" && name === detritus) materialReads++;
    return read(name);
  });
  expect(materialReads).toBe(1);
  expect(meshes.map(mesh => [mesh.groups?.[0]?.material, mesh.indices.length, !!mesh.uvs])).toEqual([
    [paint, 3, true], [ground, 3, false], [material, 3, true],
  ]);
});

test("F1 packets preserve UVs and textured draw ranges without dropping unbound triangles", async () => {
  const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 0, 2]);
  const uvs = new Float32Array([0, 1, 1, 0, 1, 1]);
  const indices = new Uint32Array([0, 1, 2, 1, 2, 0, 2, 0, 1]);
  const rgba = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255]);
  const { resource } = f1SceneResources({
    meshes: [{ name: terrain, kind: "road", indices, positions, uvs, groups: [{ material, start: 3, count: 3 }] }],
    bounds: [[0, 0, 0, 2, 0, 2]], omittedScenery: 0,
    textures: new Map([[material, { width: 2, height: 1, rgba, repeat: [0.5, 0.5], worldSpace: true }]]),
  });
  async function unpack(kind: string, id: number) {
    const data = Buffer.from(await resource(kind, String(id)).arrayBuffer());
    const length = data.readUInt32LE(0);
    return { header: JSON.parse(data.toString("utf8", 4, 4 + length)), payload: data.subarray(4 + Math.ceil(length / 4) * 4) };
  }
  const mesh = await unpack("mesh", 0);
  expect(mesh.header.groups).toEqual([
    { start: 0, count: 3, material: 0 }, { start: 3, count: 3, material: 1 }, { start: 6, count: 3, material: 0 },
  ]);
  expect(mesh.header.indexBytes).toBe(2);
  expect(mesh.header.normals).toBeUndefined();
  const [indexStart, indexCount] = mesh.header.indices;
  expect(indexCount).toBe(indices.length);
  expect(mesh.payload.subarray(indexStart, indexStart + 2 * indexCount)).toEqual(Buffer.from(new Uint16Array(indices).buffer));
  const [start, count] = mesh.header.uvs;
  expect(start).toBe(indexStart + 2 * indexCount + 2);
  expect(start % 4).toBe(0);
  expect(mesh.payload.subarray(start, start + 4 * count)).toEqual(Buffer.from(uvs.buffer));
  const [worldStart, worldCount] = mesh.header.uvChannels[0];
  expect(mesh.payload.subarray(worldStart, worldStart + 4 * worldCount)).toEqual(Buffer.from(new Float32Array([0, 0, 2, 0, 0, 2]).buffer));
  expect((await unpack("material", 0)).header.color).toBeUndefined();
  const textured = await unpack("material", 1);
  expect(textured.header.color).toEqual({ width: 2, height: 1, repeat: [0.5, 0.5], channel: 1, bytes: [0, 8] });
  expect(textured.payload).toEqual(Buffer.from(rgba));
});

function corridorMesh(kind: F1SceneMesh["kind"], positions: number[], indices = [0, 1, 2]): F1SceneMesh {
  return { name: kind, kind, positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

async function withStreamedMeshes({ directory, resource }: EvoSceneResources, style: VenueStyle, check: (meshes: THREE.Mesh[]) => void) {
  const venue = await loadVenue("/venue", new AbortController().signal, async () => Response.json(directory));
  const root = new THREE.Group();
  const ready = Promise.withResolvers<void>();
  const stream = streamVenue(root, venue, {
    style,
    resourceBase: "/resources",
    request: async path => {
      const [, , kind, id] = path.split("/");
      return resource(kind!, id!);
    },
    invalidate() {},
    onProgress(progress) {
      if (progress.state === "error") ready.reject(new Error(progress.error));
      else if (progress.resident.includes("base")) ready.resolve();
    },
  });
  try {
    stream.update(0, 0);
    await ready.promise;
    check(root.children[0]!.children.filter(child => child instanceof THREE.Mesh));
  } finally {
    stream.dispose();
  }
  expect(root.children).toHaveLength(0);
}

test.each(["textured", "wireframe"] as const)("F1 %s streams safe 16-bit and restart-safe 32-bit indices with worker bounds", async style => {
  const small = corridorMesh("road", [0, 0, 0, 2, 0, 0, 0, 0, 3, 0, 1, 0, -4, 2, -1],
    [0, 2, 1, 0, 1, 3, 0, 0, 1]);
  const positions = new Float32Array(0x10000 * 3);
  positions[3] = 2;
  positions[0xfffe * 3 + 2] = 2;
  positions[0xffff * 3 + 1] = 3;
  const meshes: F1SceneMesh[] = [
    small,
    { name: "max-compact", kind: "road", positions, indices: new Uint32Array([0, 1, 0xfffe]) },
    { name: "restart", kind: "road", positions, indices: new Uint32Array([0, 1, 0xffff]) },
  ];
  await withStreamedMeshes(f1SceneResources({
    meshes, bounds: meshes.map(mesh => meshBounds(mesh.positions)), omittedScenery: 0, textures: new Map(),
  }), style, rendered => {
    expect(rendered).toHaveLength(3);
    for (const [id, source] of meshes.entries()) {
      const index = source.indices[2];
      const geometry = rendered.find(mesh => mesh.geometry.index?.getX(2) === index)!.geometry;
      expect(geometry.index!.array.constructor).toBe(id === 2 ? Uint32Array : Uint16Array);
      expect(Array.from(geometry.index!.array)).toEqual(Array.from(source.indices));
      expect(geometry.drawRange).toEqual({ start: 0, count: source.indices.length });
      const reference = new THREE.BufferGeometry();
      reference.setAttribute("position", new THREE.BufferAttribute(source.positions, 3));
      reference.setIndex(new THREE.BufferAttribute(source.indices, 1));
      reference.computeVertexNormals();
      reference.computeBoundingSphere();
      if (style === "wireframe") expect(geometry.getAttribute("normal")).toBeUndefined();
      else {
        const actualNormals = geometry.getAttribute("normal").array;
        const expectedNormals = reference.getAttribute("normal").array;
        expect(actualNormals.length).toBe(expectedNormals.length);
        for (const vertex of id === 0 ? [0, 1, 2, 3, 4] : [0, 1, index!]) {
          const start = 3 * vertex;
          expect(actualNormals.slice(start, start + 3)).toEqual(expectedNormals.slice(start, start + 3));
        }
      }
      expect(geometry.boundingSphere).toEqual(reference.boundingSphere);
    }
  });
});

test.each(["textured", "wireframe"] as const)("legacy EVO packets use 32-bit indices with %s surfaces and computed bounds", async style => {
  const meshes = [
    corridorMesh("road", [0, 0, 0, 4, 0, 0, 0, 2, 0]),
    corridorMesh("road", [0, 0, 0, 0, 3, 0, 2, 0, 0]),
  ];
  const oldNormals = new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]);
  const f1 = f1SceneResources({ meshes, bounds: meshes.map(mesh => meshBounds(mesh.positions)), omittedScenery: 0, textures: new Map() });
  await withStreamedMeshes({
    directory: f1.directory,
    resource(kind, id) {
      if (kind !== "mesh") return f1.resource(kind, id);
      const mesh = meshes[Number(id)]!;
      return new Response(packet(append => ({
        positions: append(mesh.positions), indices: append(mesh.indices), normals: id === "0" ? append(oldNormals) : null,
        groups: [{ material: 0, start: 0, count: 3 }],
      })));
    },
  }, style, rendered => {
    expect(rendered).toHaveLength(2);
    for (const { geometry } of rendered) {
      const authored = geometry.getAttribute("position").getX(1) === 4;
      expect(geometry.index!.array).toEqual(new Uint32Array([0, 1, 2]));
      if (style === "wireframe") expect(geometry.getAttribute("normal")).toBeUndefined();
      else expect(geometry.getAttribute("normal").array).toEqual(authored ? oldNormals : new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1]));
      expect(geometry.boundingSphere?.radius).toBeCloseTo(authored ? Math.sqrt(5) : Math.sqrt(3.25));
    }
  });
});

test("disposing an F1 stream cancels a pending mesh request", async () => {
  const mesh = corridorMesh("road", [0, 0, 0, 2, 0, 0, 0, 0, 2]);
  const resources = f1SceneResources({ meshes: [mesh], bounds: [meshBounds(mesh.positions)], textures: new Map(), omittedScenery: 0 });
  const root = new THREE.Group();
  const pendingMesh = Promise.withResolvers<AbortSignal>();
  const states: string[] = [];
  const stream = streamVenue(root, resources.directory, {
    resourceBase: "/resources",
    request: async (path, { signal }) => {
      const [, , kind, id] = path.split("/");
      if (kind !== "mesh") return resources.resource(kind!, id!);
      const { promise, reject } = Promise.withResolvers<Response>();
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      pendingMesh.resolve(signal!);
      return promise;
    },
    invalidate() {},
    onProgress(progress) { states.push(progress.state); },
  });
  stream.update(0, 0);
  const signal = await pendingMesh.promise;
  stream.dispose();
  expect(signal.aborted).toBe(true);
  expect(root.children).toHaveLength(0);
  expect(states).toEqual(["loading"]);
});

test("disposing a textured F1 stream cancels a mesh waiting on its material", async () => {
  const mesh = corridorMesh("road", [0, 0, 0, 2, 0, 0, 0, 0, 2]);
  const resources = f1SceneResources({ meshes: [mesh], bounds: [meshBounds(mesh.positions)], textures: new Map(), omittedScenery: 0 });
  const root = new THREE.Group();
  const pendingMaterial = Promise.withResolvers<AbortSignal>();
  const states: string[] = [];
  const stream = streamVenue(root, resources.directory, {
    resourceBase: "/resources",
    style: "textured",
    request: async (path, { signal }) => {
      const [, , kind, id] = path.split("/");
      if (kind !== "material") return resources.resource(kind!, id!);
      const { promise, reject } = Promise.withResolvers<Response>();
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      pendingMaterial.resolve(signal!);
      return promise;
    },
    invalidate() {},
    onProgress(progress) { states.push(progress.state); },
  });
  stream.update(0, 0);
  const signal = await pendingMaterial.promise;
  stream.dispose();
  expect(signal.aborted).toBe(true);
  expect(root.children).toHaveLength(0);
  expect(states).toEqual(["loading"]);
});

test("F1 corridor indexes road triangles instead of circuit bounds", () => {
  const road = corridorMesh("road", [-512, 0, -512, 512, 0, 512, 512, 0, 508]);
  const kerb = corridorMesh("kerb", [300, 0, -300, 302, 0, -300, 300, 0, -302]);
  const corridor = new F1TrackCorridor([road, kerb]);

  expect(corridor.intersects(-600, -600, -600, -600)).toBe(true);
  expect(corridor.intersects(-610, -610, -610, -610)).toBe(false);
  expect(corridor.intersects(-4, -4, 4, 4)).toBe(true);
  expect(corridor.intersects(-32, 256, 32, 288)).toBe(false);
  expect(corridor.intersects(300, -302, 302, -300)).toBe(false);
  expect(corridor.intersects(-1e20, -1e20, 1e20, 1e20)).toBe(true);
  expect(corridor.intersects(1e12, -1e20, 1e20, 1e20)).toBe(false);
  expect(corridor.trim(road)).toBe(road);
  expect(corridor.trim(kerb)).toBe(kerb);
});

test("F1 corridor compacts terrain positions, indices, UVs and material ranges", () => {
  const road = corridorMesh("road", [1, 0, 1, 10, 0, 1, 1, 0, 10]);
  const corridor = new F1TrackCorridor([road]);
  const mesh = corridorMesh("terrain", [
    500, 0, 500, 1, 7, 1, 130, 8, 1, 1, 9, 10,
    505, 0, 500, 500, 0, 505,
    -2000, 0, -2000, 2000, 0, 2000, 2000, 0, -2000,
    140, 0, 1, 141, 0, 1, 140, 0, 2,
  ], [0, 4, 5, 1, 2, 3, 6, 7, 8, 3, 2, 1, 9, 10, 11, 1, 3, 2, 2, 1, 3]);
  mesh.uvs = Float32Array.from({ length: 24 }, (_, i) => i / 16);
  mesh.tint = [0.5, 0.25, 0.75, 1];
  mesh.groups = [
    { start: 0, count: 3, material: "city" },
    { start: 3, count: 9, material: "fence" },
    { start: 12, count: 3, material: "outer" },
    { start: 18, count: 3, material: "sign" },
  ];

  expect(corridor.trim(mesh)).toEqual({
    name: mesh.name, kind: mesh.kind, tint: mesh.tint,
    positions: new Float32Array([1, 7, 1, 130, 8, 1, 1, 9, 10]),
    indices: new Uint32Array([0, 1, 2, 2, 1, 0, 0, 2, 1, 1, 0, 2]),
    uvs: new Float32Array([2 / 16, 3 / 16, 4 / 16, 5 / 16, 6 / 16, 7 / 16]),
    groups: [
      { start: 0, count: 6, material: "fence" },
      { start: 9, count: 3, material: "sign" },
    ],
  });
});

test("F1 corridor retains large local faces and vertical trackside walls", () => {
  const road = corridorMesh("road", [1, 0, 1, 10, 0, 1, 1, 0, 10]);
  const corridor = new F1TrackCorridor([road]);
  const terrain = corridorMesh("terrain", [-95, 0, -95, 127, 0, 127, 127, 0, -95]);
  const wall = corridorMesh("scenery", [120, 0, 1, 120, 10, 1, 140, 10, 1]);
  const distant = corridorMesh("scenery", [120, 0, 1, 120, 10, 1, 160, 10, 1]);

  expect(corridor.trim(terrain)).toBe(terrain);
  expect(corridor.trim(wall)).toBe(wall);
  expect(corridor.trim(distant)).toBeUndefined();
  const mixed = corridorMesh("scenery", [...wall.positions, ...distant.positions], [0, 1, 2, 3, 4, 5]);
  expect(corridor.trim(mixed)?.positions).toEqual(wall.positions);
});

test("F1 corridor drops faces spanning empty space even when all vertices are near track", () => {
  const road = corridorMesh("road", [
    1, 0, 1, 10, 0, 1, 1, 0, 10,
    513, 0, 1, 522, 0, 1, 513, 0, 10,
    513, 0, 513, 522, 0, 513, 513, 0, 522,
  ], [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const corridor = new F1TrackCorridor([road]);
  const backdrop = corridorMesh("scenery", [1, 5, 1, 513, 5, 1, 513, 5, 513]);

  expect(corridor.intersects(1, 1, 513, 513)).toBe(true);
  expect(corridor.trim(backdrop)).toBeUndefined();
});

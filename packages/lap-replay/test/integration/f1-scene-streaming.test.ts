import { expect, test } from "bun:test";
import * as THREE from "three";
import { loadVenue, streamVenue, type VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import { packet, type SceneResources } from "../../server/scene-engine/packet";
import type { F1SceneMesh } from "../../server/f1-scene-geometry";
import { f1SceneResources, meshBounds } from "../../server/f1-scene-resources";
import { corridorMesh } from "../support/f1-corridor-mesh";

async function withStreamedMeshes({ directory, resource }: SceneResources, style: VenueStyle, check: (meshes: THREE.Mesh[]) => void) {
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

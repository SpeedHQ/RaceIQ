/// <reference lib="es2024.promise" />

import * as THREE from "three";
import type { SceneRuntime } from "@raceiq/scene-3d/wireframe/SceneRuntime";

type Span = [offset: number, length: number];
type ImageMap = {
  width: number; height: number; slot?: string; channel?: number;
  repeat?: [number, number]; colorSpace?: "linear"; bytes: Span;
};
type MaterialHeader = {
  shader?: string;
  tint?: [number, number, number, number];
  alphaTest?: number;
  transparent?: boolean;
  doubleSide?: boolean;
  color?: ImageMap;
  opacity?: ImageMap;
};
type MeshHeader = {
  positions: Span;
  normals?: Span | null;
  uvs: Span;
  uvChannels?: (Span | null)[];
  indices: Span;
  groups: { material: number; start: number; count: number }[];
};
type Venue = {
  cellSize: number;
  cells: string[];
  meshCount: number;
  roadBounds: [number, number, number, number, number, number];
  start?: [number, number, number];
};

type Lease<T> = { value: Promise<T>; release: () => void };
type MaterialAsset = { material: THREE.MeshLambertMaterial; dispose: () => void };
type Asset = {
  geometry: THREE.BufferGeometry | null;
  material: THREE.MeshLambertMaterial | THREE.MeshLambertMaterial[];
  triangles: number;
  releaseMaterials: () => void;
};
type Tile = {
  root: THREE.Group;
  placements: number;
  triangles: number;
  controller: AbortController;
  meshes: Map<number, Lease<Asset>>;
  loaded: boolean;
  error?: string;
};

async function get(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
}

export async function loadVenue(signal: AbortSignal) {
  const venue: Venue = await (await get("/venue", signal)).json();
  if (!venue || !Number.isFinite(venue.cellSize) || venue.cellSize <= 0 ||
      !Array.isArray(venue.cells) || !venue.cells.includes("base") ||
      !Number.isSafeInteger(venue.meshCount) || venue.meshCount <= 0 ||
      !Array.isArray(venue.roadBounds) || venue.roadBounds.length !== 6 || !venue.roadBounds.every(Number.isFinite) ||
      (venue.start !== undefined && (!Array.isArray(venue.start) || venue.start.length !== 3 || !venue.start.every(Number.isFinite)))) {
    throw new Error("Invalid venue manifest");
  }
  return venue;
}

function payloadLoader() {
  const waiting = new Set<() => void>();
  let active = 0;
  const pump = () => {
    while (active < 6) {
      const next = waiting.values().next().value;
      if (!next) return;
      waiting.delete(next);
      next();
    }
  };
  return (path: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer | null>();
    const cancel = () => { waiting.delete(start); reject(signal.reason); };
    const start = () => {
      signal.removeEventListener("abort", cancel);
      active++;
      void get(path, signal)
        .then(response => response.status === 204 ? null : response.arrayBuffer())
        .then(resolve, reject)
        .finally(() => { active--; pump(); });
    };
    signal.addEventListener("abort", cancel, { once: true });
    waiting.add(start);
    pump();
    return promise;
  };
}

function waitForLease<T>(lease: Lease<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  // Stop this consumer without cancelling a resource still shared by another cell.
  const abort = () => reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  void lease.value.then(value => {
    signal.removeEventListener("abort", abort);
    resolve(value);
  }, error => {
    signal.removeEventListener("abort", abort);
    reject(error);
  });
  return promise;
}

function resourcePool<T>(load: (id: number, signal: AbortSignal) => Promise<T>, dispose: (value: T) => void) {
  const entries = new Map<number, { controller: AbortController; refs: number; value: Promise<T> }>();
  return (id: number): Lease<T> => {
    let entry = entries.get(id);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, refs: 0, value: load(id, controller.signal) };
      entries.set(id, entry);
    }
    entry.refs++;
    const owned = entry;
    return {
      value: owned.value,
      release() {
        if (--owned.refs !== 0) return;
        entries.delete(id);
        owned.controller.abort();
        // A result that races with cancellation still belongs to this entry, not a revisit.
        void owned.value.then(dispose, () => {});
      },
    };
  };
}

const decoder = new TextDecoder();
function unpack<T>(data: ArrayBuffer) {
  const size = new DataView(data).getUint32(0, true);
  const offset = 4 + Math.ceil(size / 4) * 4;
  if (offset > data.byteLength) throw new Error("Truncated venue asset header");
  return { header: JSON.parse(decoder.decode(new Uint8Array(data, 4, size))) as T, offset };
}

function makeMap(data: ArrayBuffer, offset: number, image: ImageMap, kind: "albedo" | "opaque-albedo" | "opacity") {
  let texels = new Uint8Array(data, offset + image.bytes[0], image.bytes[1]);
  const opacity = kind === "opacity";
  if (texels.length !== image.width * image.height * (opacity ? 1 : 4)) {
    throw new Error(`Invalid venue ${kind} texture size`);
  }
  if (opacity) {
    // Stock alpha maps read red in the node renderer and green in the GLSL shader.
    const mask = new Uint8Array(texels.length * 2);
    for (let i = 0; i < texels.length; i++) mask[2 * i] = mask[2 * i + 1] = texels[i]!;
    texels = mask;
  } else if (kind === "opaque-albedo") {
    // Authored opacity replaces albedo alpha rather than multiplying it.
    for (let i = 3; i < texels.length; i += 4) texels[i] = 255;
  }
  const map = new THREE.DataTexture(texels, image.width, image.height, opacity ? THREE.RGFormat : THREE.RGBAFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.channel = image.channel ?? 0;
  if (image.repeat) map.repeat.set(...image.repeat);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.colorSpace = !opacity && image.colorSpace !== "linear" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  map.needsUpdate = true;
  return map;
}

function readMaterial(data: ArrayBuffer, header: MaterialHeader, offset: number) {
  const alphaTest = header.alphaTest ?? 0;
  const transparent = header.transparent === true;
  const mask = transparent || alphaTest > 0 ? header.opacity : undefined;
  const legacyColor = header.color?.slot?.startsWith("tx") &&
    (header.shader?.startsWith("dynamictrack") || header.shader?.startsWith("default"));
  const tint = header.tint ?? [1, 1, 1, 1] as const;
  const material = new THREE.MeshLambertMaterial({
    alphaTest, transparent, depthWrite: !transparent,
    opacity: transparent ? tint[3] : 1,
    side: header.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  });
  if (!legacyColor) material.color.setRGB(tint[0], tint[1], tint[2]);
  const dispose = () => {
    material.map?.dispose();
    material.alphaMap?.dispose();
    material.dispose();
  };
  try {
    if (header.color) material.map = makeMap(data, offset, header.color, mask ? "opaque-albedo" : "albedo");
    if (mask) material.alphaMap = makeMap(data, offset, mask, "opacity");
    return { material, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function streamVenue(runtime: SceneRuntime, venue: Venue, status: HTMLElement) {
  const { canvas, controls, scene } = runtime;
  const available = new Set(venue.cells);
  const tiles = new Map<string, Tile>();
  const fetchPayload = payloadLoader();
  let centerX = Infinity, centerZ = Infinity;
  let framePending = false;
  let deadline = performance.now() + 6;
  let pause: Promise<void> | undefined;

  function yieldForInput() {
    if (!pause && performance.now() >= deadline) {
      const { promise, resolve } = Promise.withResolvers<void>();
      pause = promise;
      setTimeout(() => {
        deadline = performance.now() + 6;
        pause = undefined;
        resolve();
      }, 0);
    }
    return pause;
  }

  function draw() {
    if (framePending) return;
    framePending = true;
    const done = () => { framePending = false; };
    void runtime.requestFrame().then(done, done);
  }

  const acquireMaterial = resourcePool<MaterialAsset>(async (id, signal) => {
    const data = await fetchPayload(`/material/${id}`, signal);
    if (!data) throw new Error(`/material/${id}: empty response`);
    const turn = yieldForInput();
    if (turn) await turn;
    signal.throwIfAborted();
    const { header, offset } = unpack<MaterialHeader>(data);
    return readMaterial(data, header, offset);
  }, resource => resource.dispose());

  const acquireMesh = resourcePool<Asset>(async (id, signal) => {
    const path = `/mesh/${id}`;
    const data = await fetchPayload(path, signal);
    signal.throwIfAborted();
    if (!data) throw new Error(`${path}: empty response`);
    const { header, offset } = unpack<MeshHeader>(data);
    const bindings = new Map<number, { lease: Lease<MaterialAsset>; index: number }>();
    const releaseMaterials = () => {
      for (const { lease } of bindings.values()) lease.release();
      bindings.clear();
    };
    signal.addEventListener("abort", releaseMaterials, { once: true });
    let geometry: THREE.BufferGeometry | null = null;
    let triangles = 0;
    try {
      for (const { material, start, count } of header.groups) {
        let binding = bindings.get(material);
        if (!binding) {
          binding = { lease: acquireMaterial(material), index: bindings.size };
          bindings.set(material, binding);
        }
        geometry ??= new THREE.BufferGeometry();
        const previous = geometry.groups.at(-1);
        if (previous && previous.materialIndex === binding.index && previous.start + previous.count === start) {
          previous.count += count;
        } else {
          geometry.addGroup(start, count, binding.index);
        }
        triangles += count / 3;
      }
      const materials = await Promise.all(Array.from(bindings.values(), async ({ lease }) => (await waitForLease(lease, signal)).material));
      if (geometry) {
        const turn = yieldForInput();
        if (turn) await turn;
        signal.throwIfAborted();
        const floats = ([start, count]: Span, stride: number) => new THREE.BufferAttribute(new Float32Array(data, offset + start, count), stride);
        geometry.setAttribute("position", floats(header.positions, 3));
        geometry.setAttribute("uv", floats(header.uvs, 2));
        header.uvChannels?.forEach((span, i) => {
          if (span) geometry!.setAttribute(`uv${i + 1}`, floats(span, 2));
        });
        geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(data, offset + header.indices[0], header.indices[1]), 1));
        if (header.normals) geometry.setAttribute("normal", floats(header.normals, 3));
        else geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        if (geometry.groups.length === 1) {
          const { start, count } = geometry.groups[0]!;
          geometry.setDrawRange(start, count);
          geometry.clearGroups();
          return { geometry, material: materials[0]!, triangles, releaseMaterials };
        }
      }
      return { geometry, material: materials, triangles, releaseMaterials };
    } catch (error) {
      geometry?.dispose();
      releaseMaterials();
      throw error;
    } finally {
      signal.removeEventListener("abort", releaseMaterials);
    }
  }, asset => {
    asset.geometry?.dispose();
    asset.releaseMaterials();
  });

  async function place(tile: Tile, asset: Asset, matrices: Float32Array, signal: AbortSignal) {
    const { geometry, material } = asset;
    if (!geometry) return;
    const count = matrices.length / 16;
    const transform = new THREE.Matrix4();
    const addMesh = () => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(transform);
      tile.root.add(mesh);
    };
    if (count === 1) {
      transform.fromArray(matrices);
      addMesh();
    } else {
      let reflected: Set<number> | undefined;
      const sphere = new THREE.Sphere();
      const posed = new THREE.Sphere();
      for (let i = 0; i < count; i++) {
        if ((i & 255) === 0) {
          const turn = yieldForInput();
          if (turn) await turn;
          signal.throwIfAborted();
        }
        transform.fromArray(matrices, i * 16);
        // InstancedMesh does not support reflected transforms.
        if (transform.determinant() < 0) {
          (reflected ??= new Set()).add(i);
          addMesh();
        } else {
          sphere.union(posed.copy(geometry.boundingSphere!).applyMatrix4(transform));
        }
      }
      const positives = count - (reflected?.size ?? 0);
      if (positives === 1) {
        let i = 0;
        while (reflected?.has(i)) i++;
        transform.fromArray(matrices, i * 16);
        addMesh();
      } else if (positives > 1) {
        const mesh = new THREE.InstancedMesh(geometry, material, positives);
        try {
          if (!reflected) mesh.instanceMatrix.array.set(matrices);
          else {
            let dst = 0;
            for (let i = 0; i < count; i++) {
              if ((i & 255) === 0) {
                const turn = yieldForInput();
                if (turn) await turn;
                signal.throwIfAborted();
              }
              if (!reflected.has(i)) mesh.setMatrixAt(dst++, transform.fromArray(matrices, i * 16));
            }
          }
        } catch (error) {
          mesh.dispose();
          throw error;
        }
        mesh.matrixAutoUpdate = false;
        mesh.boundingSphere = sphere;
        mesh.instanceMatrix.needsUpdate = true;
        tile.root.add(mesh);
      }
    }
    tile.placements += count;
    tile.triangles += count * asset.triangles;
  }

  function clearPlacement(root: THREE.Group) {
    root.removeFromParent();
    for (const child of root.children) if (child instanceof THREE.InstancedMesh) child.dispose();
    root.clear();
  }

  async function loadCell(id: string, tile: Tile) {
    const { signal } = tile.controller;
    const data = await fetchPayload(`/cell/${id}`, signal);
    if (!data) throw new Error(`/cell/${id}: empty response`);
    const view = new DataView(data);
    let cursor = 0;
    async function worker() {
      while (cursor < view.byteLength) {
        const turn = yieldForInput();
        if (turn) await turn;
        signal.throwIfAborted();
        // A second worker may have consumed the final batch during the yield.
        if (cursor === view.byteLength) return;
        if (view.byteLength - cursor < 8) throw new Error("Truncated placement batch header");
        const meshId = view.getUint32(cursor, true);
        const count = view.getUint32(cursor + 4, true);
        cursor += 8;
        if (meshId >= venue.meshCount) throw new Error("Invalid placement mesh ID");
        if (!count || count > (view.byteLength - cursor) / 64) throw new Error("Invalid placement batch size");
        const matrices = new Float32Array(view.buffer, cursor, count * 16);
        cursor += count * 64;
        let mesh = tile.meshes.get(meshId);
        if (!mesh) {
          mesh = acquireMesh(meshId);
          tile.meshes.set(meshId, mesh);
        }
        const asset = await waitForLease(mesh, signal);
        signal.throwIfAborted();
        await place(tile, asset, matrices, signal);
        draw();
      }
    }
    await Promise.all([worker(), worker()]);
  }

  function evict(tile: Tile) {
    tile.controller.abort();
    clearPlacement(tile.root);
    for (const mesh of tile.meshes.values()) mesh.release();
    tile.meshes.clear();
  }

  function report() {
    const resident: string[] = [];
    let error: string | undefined;
    let placements = 0, triangles = 0;
    for (const [id, tile] of tiles) {
      error ??= tile.error;
      if (!tile.loaded) continue;
      resident.push(id);
      placements += tile.placements;
      triangles += tile.triangles;
    }
    const state = error ? "error" : resident.length === tiles.size ? "ready" : "loading";
    canvas.dataset.streamState = state;
    canvas.dataset.streamCenter = `${centerX},${centerZ}`;
    canvas.dataset.streamCells = resident.join(" ");
    status.textContent = `Original EVO Brands Hatch · ${error ?? (state === "loading" ? "streaming" : "ready")} · resident ${resident.length} of ${available.size} cells · ${placements.toLocaleString("en-US")} placements · ${triangles.toLocaleString("en-US")} triangles · Drag to orbit · Scroll to zoom · WASD to move`;
  }

  function failTile(id: string, tile: Tile, error: unknown) {
    if (tile.controller.signal.aborted) return;
    tile.error = `Cell ${id} failed: ${error instanceof Error ? error.message : String(error)}`;
    tile.loaded = false;
    evict(tile);
    report();
    draw();
  }

  function selectCells() {
    const gx = Math.floor(controls.target.x / venue.cellSize);
    const gz = Math.floor(controls.target.z / venue.cellSize);
    if (gx === centerX && gz === centerZ) return;
    centerX = gx;
    centerZ = gz;
    const wanted = new Set(["base"]);
    const center = `${gx},${gz}`;
    if (available.has(center)) wanted.add(center);
    for (let z = gz - 1; z <= gz + 1; z++) {
      for (let x = gx - 1; x <= gx + 1; x++) {
        const id = `${x},${z}`;
        if (available.has(id)) wanted.add(id);
      }
    }
    for (const [id, tile] of tiles) {
      if (wanted.has(id)) continue;
      tiles.delete(id);
      evict(tile);
    }
    for (const id of wanted) {
      if (tiles.has(id)) continue;
      const tile: Tile = {
        controller: new AbortController(), root: new THREE.Group(), meshes: new Map(),
        loaded: false, placements: 0, triangles: 0,
      };
      tile.root.matrixAutoUpdate = false;
      tiles.set(id, tile);
      scene.add(tile.root);
      void loadCell(id, tile).then(() => {
        if (tile.controller.signal.aborted) return;
        tile.loaded = true;
        report();
      }, error => failTile(id, tile, error));
    }
    report();
    draw();
  }

  controls.addEventListener("change", selectCells);
  selectCells();
  return () => {
    controls.removeEventListener("change", selectCells);
    for (const tile of tiles.values()) evict(tile);
    tiles.clear();
    canvas.dataset.streamCells = "";
  };
}

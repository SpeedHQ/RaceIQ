/// <reference lib="es2024.promise" />

import * as THREE from "three";
import { THREE_COLORS } from "../wireframe-utils";
import { venueEdges, type EdgeRange } from "./venue-edges";
import type { MeshGeometry, MeshGeometryReply, MeshGeometryRequest } from "./venue-geometry.worker";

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
  uvs?: Span;
  uvChannels?: (Span | null)[];
  indices: Span;
  indexBytes?: 2 | 4;
  /**
   * `kerb` marks kerb and rumble-strip surfaces, edged in the kerb colour in the wireframe style.
   * `tree` marks vegetation, drawn only in the textured style.
   */
  groups: { material: number; start: number; count: number; kerb?: boolean; tree?: boolean }[];
};
/** Game venue look: authored materials and textures, or the app's black wireframe. */
export type VenueStyle = "textured" | "wireframe";
export const VENUE_STYLES: readonly VenueStyle[] = ["textured", "wireframe"];
type Bounds = [minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number];
type VenuePoint = { x: number; y: number; z: number };
export type VenueLines = {
  leftEdge?: VenuePoint[];
  rightEdge?: VenuePoint[];
  centerLine?: VenuePoint[];
  raceLine?: VenuePoint[];
  additionalSections?: { leftEdge: VenuePoint[]; rightEdge: VenuePoint[] }[];
};
export type Venue = {
  cellSize: number;
  cells: string[];
  cellBounds?: Record<string, Bounds>;
  meshCount: number;
  roadBounds: Bounds;
  start?: [number, number, number];
  lines?: VenueLines;
  resourceBase?: string;
};

type Lease<T> = { value: Promise<T>; release: () => void };
type MaterialAsset = { material: THREE.MeshLambertMaterial; dispose: () => void };
type Asset = {
  geometry: THREE.BufferGeometry | null;
  material: THREE.Material | THREE.Material[];
  /** Wireframe feature-edge line segments, split so kerbs keep their own colour. */
  lines: THREE.BufferGeometry | null;
  kerbLines: THREE.BufferGeometry | null;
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

type VenueRequest = (path: string, init: RequestInit) => Promise<Response>;

export class VenueHttpError extends Error {
  readonly status: number;
  constructor(path: string, status: number) {
    super(`${path}: HTTP ${status}`);
    this.status = status;
  }
}

async function get(request: VenueRequest, path: string, signal: AbortSignal) {
  const response = await request(path, { signal, mode: "same-origin" });
  if (!response.ok) throw new VenueHttpError(path, response.status);
  return response;
}

function validVenueLine(points: unknown): boolean {
  return Array.isArray(points) && points.every(point => point && Number.isFinite(point.x)
    && Number.isFinite(point.y) && Number.isFinite(point.z));
}

function validVenueLines(lines: VenueLines): boolean {
  return !!lines && typeof lines === "object" && !Array.isArray(lines)
    && [lines.leftEdge, lines.rightEdge, lines.centerLine, lines.raceLine].every(line => line === undefined || validVenueLine(line))
    && (lines.additionalSections === undefined || Array.isArray(lines.additionalSections)
      && lines.additionalSections.every(section => section && validVenueLine(section.leftEdge) && validVenueLine(section.rightEdge)));
}

export async function loadVenue(path: string, signal: AbortSignal, request: VenueRequest = fetch) {
  const venue: Venue = await (await get(request, path, signal)).json();
  if (!venue || !Number.isFinite(venue.cellSize) || venue.cellSize <= 0 ||
      !Array.isArray(venue.cells) || !venue.cells.includes("base") ||
      !venue.cells.every(cell => typeof cell === "string" && /^(?:base|-?\d+,-?\d+)$/.test(cell)) ||
      !Number.isSafeInteger(venue.meshCount) || venue.meshCount <= 0 ||
      !Array.isArray(venue.roadBounds) || venue.roadBounds.length !== 6 || !venue.roadBounds.every(Number.isFinite) ||
      (venue.lines !== undefined && !validVenueLines(venue.lines)) ||
      (venue.cellBounds !== undefined && (
        !venue.cellBounds || typeof venue.cellBounds !== "object" || Array.isArray(venue.cellBounds) ||
        !venue.cells.every(id => {
          if (id === "base") return true;
          const bounds = venue.cellBounds![id];
          return Array.isArray(bounds) && bounds.length === 6 && bounds.every(Number.isFinite) &&
            bounds[0] <= bounds[3] && bounds[1] <= bounds[4] && bounds[2] <= bounds[5];
        })
      )) ||
      (venue.start !== undefined && (!Array.isArray(venue.start) || venue.start.length !== 3 || !venue.start.every(Number.isFinite)))) {
    throw new Error("Invalid venue manifest");
  }
  return venue;
}

type LoadMetrics = { payloadBytes: number; geometryMs: number };

function payloadLoader(request: VenueRequest, metrics?: LoadMetrics) {
  const baseQueue = new Set<() => void>();
  const detailQueue = new Set<() => void>();
  let active = 0;
  let activeDetails = 0;
  let baseComplete = false;
  const pump = () => {
    while (active < 6) {
      // Leave room for new base mesh and material requests even when detail materials fan out.
      const queue = baseQueue.size ? baseQueue : baseComplete || activeDetails < 2 ? detailQueue : undefined;
      if (!queue) return;
      const next = queue.values().next().value;
      if (!next) return;
      queue.delete(next);
      next();
    }
  };
  function load(path: string, signal: AbortSignal, base: boolean) {
    signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer | null>();
    const queue = base ? baseQueue : detailQueue;
    const cancel = () => { queue.delete(start); reject(signal.reason); };
    const start = () => {
      signal.removeEventListener("abort", cancel);
      active++;
      if (!base) activeDetails++;
      void get(request, path, signal)
        .then(response => response.status === 204 ? null : response.arrayBuffer())
        .then(data => {
          if (metrics && data) metrics.payloadBytes += data.byteLength;
          resolve(data);
        }, reject)
        .finally(() => {
          active--;
          if (!base) activeDetails--;
          pump();
        });
    };
    signal.addEventListener("abort", cancel, { once: true });
    queue.add(start);
    pump();
    return promise;
  }
  return {
    load,
    finishBase() {
      baseComplete = true;
      pump();
    },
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

function resourcePool<T>(load: (id: number, signal: AbortSignal, base: boolean) => Promise<T>, dispose: (value: T) => void) {
  const entries = new Map<number, { controller: AbortController; refs: number; value: Promise<T> }>();
  return (id: number, base: boolean): Lease<T> => {
    let entry = entries.get(id);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, refs: 0, value: load(id, controller.signal, base) };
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

function meshGeometryWorker() {
  type Job = { request: MeshGeometryRequest; resolve: (value: MeshGeometry) => void; reject: (reason: unknown) => void };
  const baseQueue = new Set<Job>();
  const detailQueue = new Set<Job>();
  let active: Job | undefined;
  let worker: Worker | undefined;
  let failure: Error | undefined;

  function close(reason: Error) {
    failure = reason;
    worker?.terminate();
    worker = undefined;
    active?.reject(reason);
    active = undefined;
    for (const queue of [baseQueue, detailQueue]) {
      for (const job of queue) job.reject(reason);
      queue.clear();
    }
  }

  function pump() {
    if (active || !worker) return;
    const waiting = baseQueue.size ? baseQueue : detailQueue;
    const job = waiting.values().next().value;
    if (!job) return;
    waiting.delete(job);
    active = job;
    // Keep queued packets here so eviction can discard them before they reach the worker.
    try { worker.postMessage(job.request, [job.request.data]); }
    catch (error) { close(error instanceof Error ? error : new Error(String(error))); }
  }

  function open() {
    const instance = new Worker(new URL("./venue-geometry.worker.ts", import.meta.url), { type: "module" });
    instance.onmessage = ({ data }: MessageEvent<MeshGeometryReply>) => {
      const job = active;
      active = undefined;
      if ("error" in data) job?.reject(new Error(data.error));
      else job?.resolve(data);
      pump();
    };
    instance.onerror = event => close(new Error(event.message || "Venue geometry worker failed"));
    instance.onmessageerror = () => close(new Error("Invalid venue geometry worker response"));
    return instance;
  }

  return {
    async prepare(request: MeshGeometryRequest, signal: AbortSignal, base: boolean) {
      signal.throwIfAborted();
      if (failure) throw failure;
      worker ??= open();
      const { promise, resolve, reject } = Promise.withResolvers<MeshGeometry>();
      const job = { request, resolve, reject };
      const waiting = base ? baseQueue : detailQueue;
      const abort = () => { waiting.delete(job); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      waiting.add(job);
      pump();
      try { return await promise; }
      finally { signal.removeEventListener("abort", abort); }
    },
    close,
  };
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

type VenueProgress = {
  state: "error" | "loading" | "ready";
  roadVisible: boolean;
  centerX: number;
  centerZ: number;
  resident: string[];
  placements: number;
  triangles: number;
  error: string | undefined;
};

export interface VenueStream {
  update(worldX: number, worldZ: number, overview?: boolean, camera?: THREE.Camera): void;
  refreshTheme(): void;
  dispose(): void;
}

export function streamVenue(
  root: THREE.Scene | THREE.Group,
  venue: Venue,
  { resourceBase, request = fetch, basePayload, invalidate, onProgress, metrics, style = "textured" }: {
    resourceBase: string;
    request?: VenueRequest;
    basePayload?: ArrayBuffer;
    invalidate: () => void;
    onProgress: (progress: VenueProgress) => void;
    metrics?: LoadMetrics;
    style?: VenueStyle;
  },
): VenueStream {
  const { cellSize } = venue;
  const step = cellSize / 2;
  // Keep a two-kilometre approach window without making long layouts fully resident.
  const loadRadiusSquared = (32 * cellSize) ** 2;
  const retainRadiusSquared = (40 * cellSize) ** 2;
  const maxDetails = 256;
  // Each cell has two placement workers sharing the six payload slots.
  const maxActiveDetails = 3;
  const maxOverhang = 4 * cellSize;
  const details: {
    id: string;
    centerX: number;
    centerZ: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    bounds: Bounds;
    visible: boolean;
    distanceSquared: number;
  }[] = [];
  for (const id of venue.cells) {
    if (id === "base") continue;
    const comma = id.indexOf(",");
    const homeX = Number(id.slice(0, comma)) * cellSize;
    const homeZ = Number(id.slice(comma + 1)) * cellSize;
    const bounds = venue.cellBounds?.[id];
    // An aggregate box may span the circuit without touching most of it.
    details.push({
      id, centerX: homeX + step, centerZ: homeZ + step,
      minX: Math.max(homeX - maxOverhang, bounds?.[0] ?? homeX),
      maxX: Math.min(homeX + cellSize + maxOverhang, bounds?.[3] ?? homeX + cellSize),
      minZ: Math.max(homeZ - maxOverhang, bounds?.[2] ?? homeZ),
      maxZ: Math.min(homeZ + cellSize + maxOverhang, bounds?.[5] ?? homeZ + cellSize),
      bounds: bounds ?? [homeX, venue.roadBounds[1], homeZ, homeX + cellSize, venue.roadBounds[4], homeZ + cellSize],
      visible: false, distanceSquared: 0,
    });
  }
  const tiles = new Map<string, Tile>();
  const activeDetails = new Set<Tile>();
  const drivingDetails = new Set<string>();
  const pendingDetails: typeof details = [];
  const localProjection = new THREE.Matrix4();
  const previousProjection = new THREE.Matrix4();
  const frustum = new THREE.Frustum();
  const box = new THREE.Box3();
  let camera: THREE.Camera | undefined;
  let frustumActive = false;
  let coordinateSystem: THREE.Camera["coordinateSystem"];
  let reversedDepth: boolean;
  let orderDirty = false;
  const payload = payloadLoader(request, metrics);
  const meshWorker = meshGeometryWorker();
  let centerX = Infinity, centerZ = Infinity;
  let sectorX = Infinity, sectorZ = Infinity;
  let overview = false;
  let roadVisible = false;
  let disposed = false;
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
    if (!disposed) invalidate();
  }

  // Wireframe: surfaces fill flat black and hide what is behind them; only creases and open boundaries are
  // lined, so flat grass and road stay solid black. Authored face culling is unknown, so fills are double-sided.
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: THREE_COLORS.appBg,
    side: THREE.DoubleSide,
    // Push fills back so their own edges still pass the depth test.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const fillMaterials = [fillMaterial];
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: THREE_COLORS.wireframeStructure,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  const kerbEdgeMaterial = new THREE.LineBasicMaterial({
    color: THREE_COLORS.surfaceContact,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });

  const acquireMaterial = resourcePool<MaterialAsset>(async (id, signal, base) => {
    const path = `${resourceBase}/material/${id}`;
    const data = await payload.load(path, signal, base);
    if (!data) throw new Error(`${path}: empty response`);
    const turn = yieldForInput();
    if (turn) await turn;
    signal.throwIfAborted();
    const { header, offset } = unpack<MaterialHeader>(data);
    return readMaterial(data, header, offset);
  }, resource => resource.dispose());

  const releaseNothing = () => {};

  function setSurface(geometry: THREE.BufferGeometry, header: MeshHeader, data: ArrayBuffer, offset: number, surface: MeshGeometry | null) {
    const payload = surface?.data ?? data;
    const floats = ([start, count]: Span, stride: number) => new THREE.BufferAttribute(new Float32Array(payload, offset + start, count), stride);
    const position = floats(header.positions, 3);
    geometry.setAttribute("position", position);
    const [indexStart, indexCount] = header.indices;
    const index = header.indexBytes === 2 ? new Uint16Array(payload, offset + indexStart, indexCount)
      : new Uint32Array(payload, offset + indexStart, indexCount);
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    return { floats, positions: position.array as Float32Array, indices: index };
  }

  function setSphere(geometry: THREE.BufferGeometry, surface: MeshGeometry | null) {
    if (!surface) return geometry.computeBoundingSphere();
    const [x, y, z, radius] = surface.sphere;
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), radius);
  }

  async function texturedAsset(data: ArrayBuffer, header: MeshHeader, offset: number, signal: AbortSignal, base: boolean): Promise<Asset> {
    const { indexBytes } = header;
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
          binding = { lease: acquireMaterial(material, base), index: bindings.size };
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
      const [materials, surface] = await Promise.all([
        Promise.all(Array.from(bindings.values(), async ({ lease }) => (await waitForLease(lease, signal)).material)),
        geometry && indexBytes !== undefined
          ? meshWorker.prepare({ data, offset, positions: header.positions, indices: header.indices, indexBytes }, signal, base)
          : null,
      ]);
      const empty = { geometry, material: materials, lines: null, kerbLines: null, triangles, releaseMaterials };
      if (!geometry) return empty;
      const turn = yieldForInput();
      if (turn) await turn;
      signal.throwIfAborted();
      const geometryStart = metrics ? performance.now() : 0;
      const { floats } = setSurface(geometry, header, data, offset, surface);
      if (header.uvs) geometry.setAttribute("uv", floats(header.uvs, 2));
      header.uvChannels?.forEach((span, i) => {
        if (span) geometry!.setAttribute(`uv${i + 1}`, floats(span, 2));
      });
      if (surface?.normals) geometry.setAttribute("normal", new THREE.BufferAttribute(surface.normals, 3));
      else if (header.normals) geometry.setAttribute("normal", floats(header.normals, 3));
      else geometry.computeVertexNormals();
      setSphere(geometry, surface);
      if (metrics) metrics.geometryMs += performance.now() - geometryStart;
      if (geometry.groups.length === 1) {
        const { start, count } = geometry.groups[0]!;
        geometry.setDrawRange(start, count);
        geometry.clearGroups();
        return { ...empty, material: materials[0]! };
      }
      return empty;
    } catch (error) {
      geometry?.dispose();
      releaseMaterials();
      throw error;
    } finally {
      signal.removeEventListener("abort", releaseMaterials);
    }
  }

  async function wireframeAsset(data: ArrayBuffer, header: MeshHeader, offset: number, signal: AbortSignal, base: boolean): Promise<Asset> {
    const { indexBytes } = header;
    const ranges: EdgeRange[] = [];
    let triangles = 0;
    for (const group of header.groups) {
      // Trees would bury the wireframe in foliage edges.
      if (group.tree) continue;
      const { start, count } = group;
      const kerb = group.kerb === true;
      const previous = ranges.at(-1);
      if (previous && previous.kerb === kerb && previous.start + previous.count === start) previous.count += count;
      else ranges.push({ start, count, kerb });
      triangles += count / 3;
    }
    if (!ranges.length) return { geometry: null, material: fillMaterials, lines: null, kerbLines: null, triangles: 0, releaseMaterials: releaseNothing };
    const geometry = new THREE.BufferGeometry();
    // Gaps between ranges stay undrawn.
    for (const { start, count } of ranges) geometry.addGroup(start, count, 0);
    const lineGeometries: THREE.BufferGeometry[] = [];
    try {
      const surface = indexBytes === undefined ? null : await meshWorker.prepare({
        data, offset, positions: header.positions, indices: header.indices, indexBytes, ranges,
      }, signal, base);
      const turn = yieldForInput();
      if (turn) await turn;
      signal.throwIfAborted();
      const geometryStart = metrics ? performance.now() : 0;
      const { positions, indices } = setSurface(geometry, header, data, offset, surface);
      setSphere(geometry, surface);
      if (ranges.length === 1) geometry.setDrawRange(ranges[0]!.start, ranges[0]!.count);
      const edges = surface?.edges ?? venueEdges(positions, indices, ranges);
      const [lines, kerbLines] = [edges.lines, edges.kerbLines].map(points => {
        if (!points.length) return null;
        const line = new THREE.BufferGeometry();
        line.setAttribute("position", new THREE.BufferAttribute(points, 3));
        line.computeBoundingSphere();
        lineGeometries.push(line);
        return line;
      }) as [THREE.BufferGeometry | null, THREE.BufferGeometry | null];
      if (metrics) metrics.geometryMs += performance.now() - geometryStart;
      return { geometry, material: fillMaterials, lines, kerbLines, triangles, releaseMaterials: releaseNothing };
    } catch (error) {
      geometry.dispose();
      for (const line of lineGeometries) line.dispose();
      throw error;
    }
  }

  const acquireMesh = resourcePool<Asset>(async (id, signal, base) => {
    const path = `${resourceBase}/mesh/${id}`;
    const data = await payload.load(path, signal, base);
    signal.throwIfAborted();
    if (!data) throw new Error(`${path}: empty response`);
    const { header, offset } = unpack<MeshHeader>(data);
    const { indexBytes } = header;
    if (indexBytes !== undefined && indexBytes !== 2 && indexBytes !== 4) throw new Error(`${path}: invalid index width`);
    return style === "wireframe" ? wireframeAsset(data, header, offset, signal, base) : texturedAsset(data, header, offset, signal, base);
  }, asset => {
    asset.geometry?.dispose();
    asset.lines?.dispose();
    asset.kerbLines?.dispose();
    asset.releaseMaterials();
  });

  async function placeLines(lines: THREE.BufferGeometry, material: THREE.LineBasicMaterial, matrices: Float32Array, signal: AbortSignal) {
    const count = matrices.length / 16;
    if (count === 1) {
      const segments = new THREE.LineSegments(lines, material);
      segments.matrixAutoUpdate = false;
      segments.matrix.fromArray(matrices);
      return segments;
    }
    // Lines cannot be instanced, so repeated placements bake their transforms into one owned geometry.
    const source = lines.getAttribute("position").array as Float32Array;
    const baked = new Float32Array(source.length * count);
    const transform = new THREE.Matrix4();
    const point = new THREE.Vector3();
    for (let i = 0, o = 0; i < count; i++) {
      if ((i & 63) === 0) {
        const turn = yieldForInput();
        if (turn) await turn;
        signal.throwIfAborted();
      }
      transform.fromArray(matrices, i * 16);
      for (let p = 0; p < source.length; p += 3, o += 3) point.fromArray(source, p).applyMatrix4(transform).toArray(baked, o);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(baked, 3));
    geometry.computeBoundingSphere();
    const segments = new THREE.LineSegments(geometry, material);
    segments.matrixAutoUpdate = false;
    segments.userData.ownsGeometry = true;
    return segments;
  }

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
    if (asset.lines) tile.root.add(await placeLines(asset.lines, edgeMaterial, matrices, signal));
    if (asset.kerbLines) tile.root.add(await placeLines(asset.kerbLines, kerbEdgeMaterial, matrices, signal));
    tile.placements += count;
    tile.triangles += count * asset.triangles;
  }

  function clearPlacement(root: THREE.Group) {
    root.removeFromParent();
    for (const child of root.children) {
      if (child instanceof THREE.InstancedMesh) child.dispose();
      else if (child instanceof THREE.LineSegments && child.userData.ownsGeometry) child.geometry.dispose();
    }
    root.clear();
  }

  async function loadCell(id: string, tile: Tile) {
    const { signal } = tile.controller;
    const base = id === "base";
    const path = `${resourceBase}/cell/${id}`;
    let data: ArrayBuffer | null;
    if (base && basePayload) {
      data = basePayload;
      basePayload = undefined;
      if (metrics) metrics.payloadBytes += data.byteLength;
    } else {
      data = await payload.load(path, signal, base);
    }
    if (!data?.byteLength) throw new Error(`${path}: empty response`);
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
          mesh = acquireMesh(meshId, base);
          tile.meshes.set(meshId, mesh);
        }
        const asset = await waitForLease(mesh, signal);
        signal.throwIfAborted();
        await place(tile, asset, matrices, signal);
        signal.throwIfAborted();
        if (base && !roadVisible && tile.triangles > 0) {
          roadVisible = true;
          updateDetails();
          report();
        }
        draw();
      }
    }
    await Promise.all([worker(), worker()]);
    if (base && !roadVisible) throw new Error("No renderable base geometry");
  }

  function evict(tile: Tile) {
    activeDetails.delete(tile);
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
    const state = error ? "error" : !pendingDetails.length && resident.length === tiles.size ? "ready" : "loading";
    onProgress({ state, roadVisible, centerX, centerZ, resident, placements, triangles, error });
  }

  function failTile(id: string, tile: Tile, error: unknown) {
    if (tile.controller.signal.aborted) return;
    tile.error = `Cell ${id} failed: ${error instanceof Error ? error.message : String(error)}`;
    tile.loaded = false;
    evict(tile);
    if (id === "base") {
      roadVisible = false;
      pendingDetails.length = 0;
      drivingDetails.clear();
      for (const [detailId, detailTile] of tiles) {
        if (detailId === "base") continue;
        tiles.delete(detailId);
        evict(detailTile);
      }
    }
    report();
    draw();
    if (id !== "base") pumpDetails();
  }

  function loadTile(id: string) {
    if (tiles.has(id)) return;
    const tile: Tile = {
      controller: new AbortController(), root: new THREE.Group(), meshes: new Map(),
      loaded: false, placements: 0, triangles: 0,
    };
    tile.root.matrixAutoUpdate = false;
    tiles.set(id, tile);
    if (id !== "base") activeDetails.add(tile);
    root.add(tile.root);
    void loadCell(id, tile).then(() => {
      if (tile.controller.signal.aborted) return;
      tile.loaded = true;
      if (id === "base") {
        payload.finishBase();
        updateDetails();
      } else {
        activeDetails.delete(tile);
        pumpDetails();
      }
      report();
      draw();
    }, error => failTile(id, tile, error));
  }

  function pumpDetails() {
    const limit = tiles.get("base")?.loaded ? maxActiveDetails : 1;
    if (disposed || !pendingDetails.length || activeDetails.size >= limit) return;
    if (camera) {
      camera.updateWorldMatrix(true, false);
      root.updateWorldMatrix(true, false);
      // Extract the frustum in venue coordinates, including the scene root's offset or reflection.
      localProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(root.matrixWorld);
      if (!frustumActive || !localProjection.equals(previousProjection)
          || coordinateSystem !== camera.coordinateSystem || reversedDepth !== camera.reversedDepth) {
        coordinateSystem = camera.coordinateSystem;
        reversedDepth = camera.reversedDepth;
        previousProjection.copy(localProjection);
        frustum.setFromProjectionMatrix(localProjection, coordinateSystem, reversedDepth);
        orderDirty = true;
      }
    } else if (frustumActive) {
      orderDirty = true;
    }
    frustumActive = camera !== undefined;
    if (orderDirty) {
      const x = (sectorX + 0.5) * step;
      const z = (sectorZ + 0.5) * step;
      for (const detail of pendingDetails) {
        const [minX, minY, minZ, maxX, maxY, maxZ] = detail.bounds;
        box.min.set(minX, minY, minZ);
        box.max.set(maxX, maxY, maxZ);
        detail.visible = frustumActive && frustum.intersectsBox(box);
        detail.distanceSquared = (detail.centerX - x) ** 2 + (detail.centerZ - z) ** 2;
      }
      // Keep the next request at the tail so draining slots does not shift the queue.
      pendingDetails.sort((a, b) => Number(a.visible) - Number(b.visible) || b.distanceSquared - a.distanceSquared);
      orderDirty = false;
    }
    while (activeDetails.size < limit && pendingDetails.length) loadTile(pendingDetails.pop()!.id);
  }

  function updateDetails() {
    pendingDetails.length = 0;
    orderDirty = true;
    // Until base completes, restrict overview to the same nearby cells as the driving view.
    if (overview && tiles.get("base")?.loaded) {
      drivingDetails.clear();
      for (const detail of details) if (!tiles.has(detail.id)) pendingDetails.push(detail);
      pumpDetails();
      return;
    }
    const x = (sectorX + 0.5) * step;
    const z = (sectorZ + 0.5) * step;
    const candidates: { detail: (typeof details)[number]; priority: number; homeDistanceSquared: number }[] = [];
    for (const detail of details) {
      const resident = tiles.has(detail.id) || drivingDetails.has(detail.id);
      const radiusSquared = resident ? retainRadiusSquared : loadRadiusSquared;
      const dx = Math.max(0, detail.minX - x, x - detail.maxX);
      const dz = Math.max(0, detail.minZ - z, z - detail.maxZ);
      const distanceSquared = dx * dx + dz * dz;
      if (distanceSquared > radiusSquared) continue;
      // Keep existing cells across small moves, including when the budget is full.
      const priority = Math.max(0, Math.sqrt(distanceSquared) - (resident ? step : 0));
      const homeDistanceSquared = (detail.centerX - x) ** 2 + (detail.centerZ - z) ** 2;
      candidates.push({ detail, priority, homeDistanceSquared });
    }
    candidates.sort((a, b) => a.priority - b.priority || a.homeDistanceSquared - b.homeDistanceSquared);
    drivingDetails.clear();
    for (let i = 0; i < Math.min(candidates.length, maxDetails); i++) {
      const { detail } = candidates[i]!;
      drivingDetails.add(detail.id);
      if (!tiles.has(detail.id)) pendingDetails.push(detail);
    }
    for (const [id, tile] of tiles) {
      if (id === "base" || drivingDetails.has(id)) continue;
      tiles.delete(id);
      evict(tile);
    }
    pumpDetails();
  }

  function update(worldX: number, worldZ: number, showWholeLayout = false, view?: THREE.Camera) {
    if (disposed || !Number.isFinite(worldX) || !Number.isFinite(worldZ)) return;
    const sx = Math.floor(worldX / step);
    const sz = Math.floor(worldZ / step);
    if (!Number.isSafeInteger(sx) || !Number.isSafeInteger(sz)) return;
    camera = view;
    const modeChanged = overview !== showWholeLayout;
    if (!modeChanged && sx === sectorX && sz === sectorZ) return;
    overview = showWholeLayout;
    sectorX = sx;
    sectorZ = sz;
    centerX = Math.floor(sx / 2);
    centerZ = Math.floor(sz / 2);
    const base = tiles.get("base");
    if (overview && !modeChanged && base?.loaded) {
      orderDirty = true;
      return;
    }
    if (roadVisible) updateDetails();
    else loadTile("base");
    report();
    draw();
  }

  return {
    update,
    refreshTheme() {
      fillMaterial.color.copy(THREE_COLORS.appBg);
      edgeMaterial.color.copy(THREE_COLORS.wireframeStructure);
      kerbEdgeMaterial.color.copy(THREE_COLORS.surfaceContact);
      draw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const tile of tiles.values()) evict(tile);
      tiles.clear();
      meshWorker.close(new Error("Venue geometry worker disposed"));
      pendingDetails.length = 0;
      drivingDetails.clear();
      camera = undefined;
      fillMaterial.dispose();
      edgeMaterial.dispose();
      kerbEdgeMaterial.dispose();
    },
  };
}

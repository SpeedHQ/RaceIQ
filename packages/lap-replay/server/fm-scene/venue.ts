import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fmMirrorsX } from "@raceiq/game-fm-2023-metadata/racing/tracks/frame";
import { archiveIdentity } from "../evo-scene-install";
import { decodeOnPool } from "../scene-engine/decode-pool";
import { packet, type SceneResources } from "../scene-engine/packet";
import type { SceneDecoder } from "../scene-engine/scene-decoder";
import type { FmLayout } from "./layouts";
import { fmDedupePath } from "./install";
import { classifyFmMaterial, isFmHelperMaterial, type FmMaterialInfo, type FmMaterialKind } from "./materials";
import {
  FmArchive,
  FmDedupe,
  decodeModelbin,
  decodePvs,
  readBurgChunks,
  rev4CC,
  createAssetManifestScanner,
  type AssetManifestRibbon,
  type BurgChunk,
  type DecodedModelbin,
  type PvsFile,
  type PvsRecord,
} from "./index";

export type FmBounds = [minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number];

export interface FmMetaMesh {
  name?: string;
  lod: number;
  lodMask: number;
  material?: string;
  triangles: number;
}

export interface FmModelMeta {
  member: string;
  error?: string;
  bbox?: FmBounds;
  meshes?: FmMetaMesh[];
  roadBounds?: FmBounds;
}

export interface FmMetaInput {
  binZip: string;
  dedupe?: string;
  members: string[];
}

export interface FmMetaResult {
  models: FmModelMeta[];
}

export interface FmMeshInput {
  binZip: string;
  dedupe?: string;
  member: string;
  meshIndex: number;
  reverse: boolean;
}

export interface FmMeshResult {
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
  indexBytes: 2 | 4;
}

export interface FmBasePart {
  member: string;
  meshIndex: number;
  material: number;
  kerb?: true;
  transform: number[];
}

export interface FmBaseTileInput {
  binZip: string;
  dedupe?: string;
  parts: FmBasePart[];
}

export interface FmBaseTileResult extends FmMeshResult {
  groups: { material: number; start: number; count: number; kerb?: true }[];
}

export interface FmVenueStats {
  instances: number;
  placements: number;
  meshCount: number;
  triangles: number;
  pvsRecords: number;
  unresolved: number;
  unresolvedGuids: number;
  missingModelbinInstances: number;
  failedModelInstances: number;
  helperOnlyInstances: number;
  invalidTransforms: number;
  failedModels: number;
}

export type FmMeshResource = {
  member: string;
  meshIndex: number;
  reverse: boolean;
  material: number;
  kerb?: true;
  tree?: true;
} | { parts: FmBasePart[] };

export interface FmVenueIndex {
  binZip: string;
  dedupe?: string;
  directory: SceneResources["directory"];
  cells: Map<string, ArrayBuffer>;
  meshes: FmMeshResource[];
  meshKinds: FmMaterialKind[];
  materials: Blob[];
  stats: FmVenueStats;
  fogBounds: FmBounds[];
}

interface RawMesh {
  index: number;
  material: FmMaterialInfo;
  triangles: number;
}

interface RawModel {
  member: string;
  bbox: FmBounds;
  meshes: RawMesh[];
  triangles: number;
  roadBounds?: FmBounds;
}

interface RawInstance {
  modelIndex: number;
  matrix3: Float32Array;
  position: [number, number, number];
}

interface RawVenue {
  models: RawModel[];
  instances: RawInstance[];
  stats: FmVenueStats;
  fogBounds: FmBounds[];
}

const CELL_SIZE = 64;
const BASE_TILE_SIZE = 512;
const BASE_TILE_PARTS = 256;

function emptyBounds(): FmBounds {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

function includeBounds(target: FmBounds, other: readonly number[]): void {
  for (const i of [0, 1, 2] as const) {
    target[i] = Math.min(target[i]!, other[i]!);
    target[i + 3] = Math.max(target[i + 3]!, other[i + 3]!);
  }
}

function finiteBounds(bounds: FmBounds): bounds is FmBounds {
  return bounds.every(Number.isFinite);
}

function transformBounds(
  matrix: readonly [number, number, number, number, number, number, number, number, number, number, number, number],
  bounds: FmBounds,
): FmBounds {
  const [m0, m1, m2, m4, m5, m6, m8, m9, m10, tx, ty, tz] = matrix;
  const cx = (bounds[0] + bounds[3]) / 2;
  const cy = (bounds[1] + bounds[4]) / 2;
  const cz = (bounds[2] + bounds[5]) / 2;
  const ex = Math.abs(bounds[3] - bounds[0]) / 2;
  const ey = Math.abs(bounds[4] - bounds[1]) / 2;
  const ez = Math.abs(bounds[5] - bounds[2]) / 2;
  const wx = m0 * cx + m4 * cy + m8 * cz + tx;
  const wy = m1 * cx + m5 * cy + m9 * cz + ty;
  const wz = m2 * cx + m6 * cy + m10 * cz + tz;
  const rX = Math.abs(m0) * ex + Math.abs(m4) * ey + Math.abs(m8) * ez;
  const rY = Math.abs(m1) * ex + Math.abs(m5) * ey + Math.abs(m9) * ez;
  const rZ = Math.abs(m2) * ex + Math.abs(m6) * ey + Math.abs(m10) * ez;
  return [wx - rX, wy - rY, wz - rZ, wx + rX, wy + rY, wz + rZ];
}

function selectedRenderMeshes<T extends { lod: number; lodMask: number; material?: string }>(meshes: readonly T[]): number[] {
  const candidates: number[] = [];
  let minLod = Infinity;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i]!;
    if (!mesh.material || isFmHelperMaterial(mesh.material)) continue;
    candidates.push(i);
    if (mesh.lod < minLod) minLod = mesh.lod;
  }
  if (candidates.length === 0) return candidates;
  return candidates.filter(index => {
    const mesh = meshes[index]!;
    return mesh.lod === minLod || mesh.lodMask === 0xffff;
  });
}

function readNameRecord(
  bytes: Uint8Array,
  view: DataView,
  meta: number,
  limit: number,
  cache: Map<number, string | undefined>,
): string | undefined {
  if (cache.has(meta)) return cache.get(meta);
  let name: string | undefined;
  if (meta >= 0 && meta + 16 <= limit && rev4CC(bytes, meta) === "Name") {
    const nameLen = view.getUint16(meta + 14, true) - 8;
    if (nameLen >= 0 && meta + 16 + nameLen <= limit) {
      let text = "";
      for (let i = 0; i < nameLen; i++) text += String.fromCharCode(bytes[meta + 16 + i]);
      name = text;
    }
  }
  cache.set(meta, name);
  return name;
}

function readModelbinMeta(bytes: Uint8Array, chunks?: BurgChunk[], totalLength = bytes.length): { bbox: FmBounds; meshes: FmMetaMesh[] } {
  const allChunks = chunks ?? readBurgChunks(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const modlChunk = allChunks.find(chunk => chunk.tag === "Modl");
  if (!modlChunk) throw new Error("modelbin: missing Modl chunk");
  const modlMeta = modlChunk.meta;
  if (modlMeta + 8 > bytes.length || rev4CC(bytes, modlMeta) !== "BBox") {
    throw new Error("modelbin: missing Modl BBox record");
  }
  const bboxHeaderSize = view.getUint16(modlMeta + 6, true);
  if (bboxHeaderSize < 8 || bboxHeaderSize > 64 || modlMeta + bboxHeaderSize + 24 > bytes.length) {
    throw new Error("modelbin: invalid Modl BBox header");
  }
  const bbox: FmBounds = [
    view.getFloat32(modlMeta + bboxHeaderSize, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 4, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 8, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 12, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 16, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 20, true),
  ];
  if (!finiteBounds(bbox)) throw new Error("modelbin: non-finite Modl BBox");

  const indexChunk = allChunks.find(chunk => chunk.tag === "IndB");
  if (!indexChunk) throw new Error("modelbin: missing IndB chunk");
  const indexCount = view.getUint32(indexChunk.offset, true);
  if (indexChunk.offset + 16 + indexCount * 4 > totalLength) {
    throw new Error("modelbin: index buffer out of bounds");
  }

  const nameCache = new Map<number, string | undefined>();
  const materials = allChunks
    .filter(chunk => chunk.tag === "MatI")
    .map(chunk => readNameRecord(bytes, view, chunk.meta, bytes.length, nameCache) ?? "");
  const meshes: FmMetaMesh[] = [];
  for (const chunk of allChunks) {
    if (chunk.tag !== "Mesh" || chunk.offset + 37 > bytes.length) continue;
    const offset = chunk.offset;
    const materialIndex = view.getUint16(offset, true);
    if (materialIndex === 0xffff) continue;
    const lodMask = view.getUint16(offset + 4, true);
    const lod = bytes[offset + 6]!;
    const indexStart = view.getUint32(offset + 25, true);
    const meshIndexCount = view.getUint32(offset + 33, true);
    if (meshIndexCount === 0 || meshIndexCount % 3 !== 0) continue;
    if (indexStart + meshIndexCount > indexCount) {
      throw new Error("modelbin: mesh index range out of bounds");
    }
    const material = materialIndex < materials.length ? materials[materialIndex] : undefined;
    const name = readNameRecord(bytes, view, chunk.meta, bytes.length, nameCache);
    meshes.push({ name: name || undefined, lod, lodMask, material: material || undefined, triangles: meshIndexCount / 3 });
  }
  return { bbox, meshes };
}

function roadBoundsFromRaw(
  bytes: Uint8Array,
  chunks: BurgChunk[],
  bbox: FmBounds,
  meshes: FmMetaMesh[],
  selected: number[],
): FmBounds | undefined {
  const roadMeshes = new Set<number>();
  for (const index of selected) {
    if (classifyFmMaterial(meshes[index]!.material)?.road) roadMeshes.add(index);
  }
  if (roadMeshes.size === 0) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const posChunks = chunks.filter(chunk => {
    if (chunk.tag !== "VerB" || chunk.offset + 16 > bytes.length) return false;
    return (
      view.getUint16(chunk.offset + 8, true) === 8 &&
      view.getUint16(chunk.offset + 10, true) === 1 &&
      view.getUint16(chunk.offset + 12, true) === 13
    );
  });
  if (posChunks.length === 0) throw new Error("modelbin: missing position VerB buffer");
  if (posChunks.length > 1) throw new Error("modelbin: multiple position VerB buffers unsupported");
  const posChunk = posChunks[0]!;
  const posDataStart = posChunk.offset + 16;
  const vertexBufferCount = view.getUint32(posChunk.offset, true);
  if (posDataStart + vertexBufferCount * 8 > bytes.length) {
    throw new Error("modelbin: position buffer out of bounds");
  }
  const indexChunk = chunks.find(chunk => chunk.tag === "IndB");
  if (!indexChunk) throw new Error("modelbin: missing IndB chunk");
  const indexCount = view.getUint32(indexChunk.offset, true);
  const indexDataStart = indexChunk.offset + 16;
  if (indexDataStart + indexCount * 4 > bytes.length) {
    throw new Error("modelbin: index buffer out of bounds");
  }
  const bounds = emptyBounds();
  let found = false;
  let meshOrdinal = -1;
  for (const chunk of chunks) {
    if (chunk.tag !== "Mesh" || chunk.offset + 37 > bytes.length) continue;
    const o = chunk.offset;
    if (view.getUint16(o, true) === 0xffff) continue;
    const indexStart = view.getUint32(o + 25, true);
    const meshIndexCount = view.getUint32(o + 33, true);
    if (meshIndexCount === 0 || meshIndexCount % 3 !== 0) continue;
    if (indexStart + meshIndexCount > indexCount) {
      throw new Error("modelbin: mesh index range out of bounds");
    }
    meshOrdinal++;
    if (!roadMeshes.has(meshOrdinal)) continue;
    found = true;
    for (let k = 0; k < meshIndexCount; k++) {
      const g = view.getUint32(indexDataStart + (indexStart + k) * 4, true);
      if (g >= vertexBufferCount) throw new Error("modelbin: mesh index out of vertex range");
      const p = posDataStart + g * 8;
      for (let axis = 0; axis < 3; axis++) {
        const raw = view.getInt16(p + axis * 2, true);
        const value = Math.fround(bbox[axis]! + ((raw + 32767) / 65534) * (bbox[axis + 3]! - bbox[axis]!));
        if (value < bounds[axis]!) bounds[axis] = value;
        if (value > bounds[axis + 3]!) bounds[axis + 3] = value;
      }
    }
  }
  return found && finiteBounds(bounds) ? bounds : undefined;
}

const META_PREFIX_BYTES = 8192;
const BURG_TABLE_START = 20;
const BURG_ENTRY_BYTES = 24;

function headerExtent(chunks: BurgChunk[]): number {
  let firstData = Infinity;
  let extent = 0;
  for (const chunk of chunks) {
    if (chunk.offset < firstData) firstData = chunk.offset;
    if (chunk.tag === "Skel" || chunk.tag === "MatI" || chunk.tag === "Mesh") extent = Math.max(extent, chunk.offset + chunk.size);
    if (chunk.tag === "IndB") extent = Math.max(extent, chunk.offset + 16);
  }
  return Math.max(extent, Number.isFinite(firstData) ? firstData : 0);
}

function readModelMetaMember(member: string, archive: FmArchive): FmModelMeta {
  const size = archive.entry(member)?.uncompressedSize ?? 0;
  let bytes = archive.readPrefix(member, META_PREFIX_BYTES);
  if (bytes.length >= BURG_TABLE_START && bytes.length < size) {
    const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(16, true);
    const tableEnd = BURG_TABLE_START + count * BURG_ENTRY_BYTES;
    if (tableEnd > bytes.length) bytes = archive.readPrefix(member, tableEnd);
  }
  const chunks = readBurgChunks(bytes, size);
  const extent = headerExtent(chunks);
  if (extent > bytes.length) bytes = archive.readPrefix(member, extent);
  const parsed = readModelbinMeta(bytes, chunks, size);
  const selected = selectedRenderMeshes(parsed.meshes);
  const hasRoad = selected.some(index => classifyFmMaterial(parsed.meshes[index]!.material)?.road);
  if (!hasRoad) return { member, bbox: parsed.bbox, meshes: parsed.meshes };
  const full = bytes.length < size ? archive.read(member) : bytes;
  const roadBounds = roadBoundsFromRaw(full, chunks, parsed.bbox, parsed.meshes, selected);
  return { member, bbox: parsed.bbox, meshes: parsed.meshes, roadBounds };
}

let workerContent: { binZip: string; dedupe?: string; archive: FmArchive; store?: FmDedupe } | undefined;
let workerDecoded: { member: string; model: DecodedModelbin } | undefined;
let workerDecodeCount = 0;
const workerGc = typeof Bun === "undefined" ? undefined : Bun.gc;

function closeFmWorkerContent(): void {
  workerDecoded = undefined;
  workerDecodeCount = 0;
  if (!workerContent) return;
  const content = workerContent;
  workerContent = undefined;
  try {
    content.archive.close();
  } finally {
    content.store?.close();
  }
}

function fmWorkerContent(binZip: string, dedupe?: string) {
  if (workerContent && workerContent.binZip === binZip && workerContent.dedupe === dedupe) return workerContent;
  closeFmWorkerContent();
  const store = dedupe ? FmDedupe.open(dedupe) : undefined;
  try {
    const archive = FmArchive.open(binZip, store ? { dedupe: store } : undefined);
    workerContent = { binZip, dedupe, archive, store };
    return workerContent;
  } catch (error) {
    store?.close();
    throw error;
  }
}

export interface FmManifestInput {
  binZip: string;
  dedupe?: string;
  ribbonId: number;
}

export const fmVenueManifestDecoder: SceneDecoder<FmManifestInput, AssetManifestRibbon> = {
  decode({ binZip, dedupe, ribbonId }) {
    const content = fmWorkerContent(binZip, dedupe);
    const scanner = createAssetManifestScanner(ribbonId);
    content.archive.readStream("AssetManifest.xml", chunk => scanner.push(chunk));
    return scanner.finish();
  },
  retire: closeFmWorkerContent,
};

export const fmVenueMetaDecoder: SceneDecoder<FmMetaInput, FmMetaResult> = {
  decode({ binZip, dedupe, members }) {
    const content = fmWorkerContent(binZip, dedupe);
    const models: FmModelMeta[] = new Array(members.length);
    for (let i = 0; i < members.length; i++) {
      const member = members[i]!;
      try {
        models[i] = readModelMetaMember(member, content.archive);
      } catch (error) {
        models[i] = { member, error: error instanceof Error ? error.message : String(error) };
      }
      if ((i & 127) === 127) workerGc?.(true);
    }
    return { models };
  },
  retire: closeFmWorkerContent,
};

function workerModel(binZip: string, dedupe: string | undefined, member: string): DecodedModelbin {
  if (workerDecoded?.member === member) return workerDecoded.model;
  const model = decodeModelbin(fmWorkerContent(binZip, dedupe).archive.read(member));
  workerDecoded = { member, model };
  workerDecodeCount++;
  if ((workerDecodeCount & 15) === 0) workerGc?.(true);
  return model;
}

function bufferTransfer(arrays: ArrayBufferView[]) {
  const buffers = new Set<ArrayBuffer>();
  for (const array of arrays) {
    if (array.buffer instanceof ArrayBuffer && array.byteLength === array.buffer.byteLength) buffers.add(array.buffer);
  }
  return [...buffers];
}

export const fmBaseTileDecoder: SceneDecoder<FmBaseTileInput, FmBaseTileResult> = {
  decode({ binZip, dedupe, parts }) {
    const groups = new Map<string, { material: number; kerb?: true; triangles: number[] }>();
    const positions: number[] = [];
    for (const part of parts) {
      const mesh = workerModel(binZip, dedupe, part.member).meshes[part.meshIndex];
      if (!mesh) throw new Error("modelbin: mesh index out of range");
      const [m0, m1, m2, m4, m5, m6, m8, m9, m10, tx, ty, tz] = part.transform as [number, number, number, number, number, number, number, number, number, number, number, number];
      const base = positions.length / 3;
      const source = mesh.positions;
      for (let i = 0; i < source.length; i += 3) {
        const x = source[i]!, y = source[i + 1]!, z = source[i + 2]!;
        positions.push(m0 * x + m4 * y + m8 * z + tx, m1 * x + m5 * y + m9 * z + ty, m2 * x + m6 * y + m10 * z + tz);
      }
      const key = `${part.material}|${part.kerb ? 1 : 0}`;
      let group = groups.get(key);
      if (!group) groups.set(key, group = { material: part.material, ...(part.kerb ? { kerb: true as const } : {}), triangles: [] });
      const reverse = determinant3(m0, m1, m2, m4, m5, m6, m8, m9, m10) < 0;
      const indices = mesh.indices;
      for (let i = 0; i < indices.length; i += 3) {
        group.triangles.push(base + indices[i]!, base + indices[reverse ? i + 2 : i + 1]!, base + indices[reverse ? i + 1 : i + 2]!);
      }
    }
    const vertexCount = positions.length / 3;
    const total = [...groups.values()].reduce((sum, group) => sum + group.triangles.length, 0);
    const indices = vertexCount > 0xffff ? new Uint32Array(total) : new Uint16Array(total);
    const ranges: FmBaseTileResult["groups"] = [];
    let start = 0;
    for (const { material, kerb, triangles } of groups.values()) {
      indices.set(triangles, start);
      ranges.push({ material, start, count: triangles.length, ...(kerb ? { kerb } : {}) });
      start += triangles.length;
    }
    return { positions: new Float32Array(positions), indices, indexBytes: indices instanceof Uint32Array ? 4 : 2, groups: ranges };
  },
  transfer: ({ positions, indices }) => bufferTransfer([positions, indices]),
  retire: closeFmWorkerContent,
};

export const fmMeshDecoder: SceneDecoder<FmMeshInput, FmMeshResult> = {
  decode({ binZip, dedupe, member, meshIndex, reverse }) {
    const model = workerModel(binZip, dedupe, member);
    const mesh = model.meshes[meshIndex];
    if (!mesh) throw new Error("modelbin: mesh index out of range");
    const positions = mesh.positions.slice();
    let indices: Uint32Array;
    if (reverse) {
      indices = new Uint32Array(mesh.indices.length);
      for (let i = 0; i < mesh.indices.length; i += 3) {
        indices[i] = mesh.indices[i]!;
        indices[i + 1] = mesh.indices[i + 2]!;
        indices[i + 2] = mesh.indices[i + 1]!;
      }
    } else {
      indices = mesh.indices.slice();
    }
    if (indices.some(value => value >= 0xffff)) {
      return { positions, indices, indexBytes: 4 };
    }
    return { positions, indices: new Uint16Array(indices), indexBytes: 2 };
  },
  transfer: ({ positions, indices }) => bufferTransfer([positions, indices]),
  retire: closeFmWorkerContent,
};

const rawCache = new Map<string, Promise<RawVenue>>();
const layoutCache = new Map<string, FmVenueIndex>();

function rawKey(layout: FmLayout): string {
  const binId = archiveIdentity(layout.binZip) ?? layout.binZip;
  const ribbonId = archiveIdentity(layout.ribbonZip) ?? layout.ribbonZip;
  return `${binId}|${ribbonId}|${layout.venue}/${layout.ribbon}`;
}

function memberName(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return slash < 0 ? path : path.slice(slash + 1);
}

function splitMembers(members: string[]): string[][] {
  if (members.length <= 512) return [members];
  const count = Math.min(4, Math.ceil(members.length / 900));
  const buckets: string[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < members.length; i++) buckets[i % count]!.push(members[i]!);
  return buckets;
}

function determinant3(m0: number, m1: number, m2: number, m4: number, m5: number, m6: number, m8: number, m9: number, m10: number): number {
  return m0 * (m5 * m10 - m9 * m6) - m4 * (m1 * m10 - m9 * m2) + m8 * (m1 * m6 - m5 * m2);
}

function findPvsMember(archive: FmArchive, venue: string, ribbon: string): { name: string; ribbonId: number } | undefined {
  const names = [...archive.entries().keys()];
  const expected = `${venue}_${ribbon}_HighPC.pvs`.toLowerCase();
  const exact = names.find(name => memberName(name).toLowerCase() === expected);
  const generic = exact ?? names.find(name => /highpc\.pvs$/i.test(name));
  return generic ? { name: generic, ribbonId: Number(ribbon) } : undefined;
}

function readTrackGeoStats(archive: FmArchive): { count: number; length: number } | undefined {
  const names = [...archive.entries().keys()];
  const name = names.find(entry => /AI[\\/]Track\.geo$/i.test(entry)) ?? names.find(entry => /track\.geo$/i.test(entry));
  if (!name) return undefined;
  try {
    const data = archive.read(name);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const head = new TextDecoder().decode(data.subarray(0, Math.min(4096, data.byteLength)));
    const start = head.indexOf("MLPDataStart:");
    const end = head.indexOf("MLPDataEnd:");
    if (start < 0) return undefined;
    const fields: Record<string, { count: number; offset: number }> = {};
    for (const line of head.substring(start, end > 0 ? end : 4096).split("\n")) {
      const match = line.trim().match(/^(\w+):(\w+):(\d+):(\d+):\s+(\d+)$/);
      if (match) fields[match[1]!] = { count: Number(match[3]), offset: Number(match[5]) };
    }
    const fx = fields.fWaypointX;
    const fy = fields.fWaypointY;
    if (!fx || !fy || fy.count < fx.count) return undefined;
    let length = 0;
    let previousX = 0;
    let previousZ = 0;
    for (let i = 0; i < fx.count; i++) {
      const x = view.getFloat32(fx.offset + i * 4, true);
      const z = view.getFloat32(fy.offset + i * 4, true);
      if (i > 0) length += Math.hypot(x - previousX, z - previousZ);
      previousX = x;
      previousZ = z;
    }
    return { count: fx.count, length };
  } catch {
    return undefined;
  }
}

async function buildRawVenue(root: string, layout: FmLayout): Promise<RawVenue> {
  const lowerEntries = new Map<string, string>();
  const lowerBase = new Map<string, string>();
  const memberSizes = new Map<string, number>();
  const dedupeFile = fmDedupePath(root);
  const dedupeStore = archiveIdentity(dedupeFile) !== undefined ? FmDedupe.open(dedupeFile) : undefined;
  let pvsRibbonId = Number(layout.ribbon);
  let pvsBytes: Uint8Array | undefined;
  try {
    const binArchive = FmArchive.open(layout.binZip, dedupeStore ? { dedupe: dedupeStore } : undefined);
    try {
      for (const [name, entry] of binArchive.entries()) {
        if (!name.toLowerCase().endsWith(".modelbin")) continue;
        lowerEntries.set(name.toLowerCase(), name);
        memberSizes.set(name, entry.uncompressedSize);
        const base = memberName(name).toLowerCase();
        if (!lowerBase.has(base)) lowerBase.set(base, name);
      }
      const ribbonArchive = FmArchive.open(layout.ribbonZip, dedupeStore ? { dedupe: dedupeStore } : undefined);
      try {
        const direct = findPvsMember(ribbonArchive, layout.venue, layout.ribbon);
        if (direct) {
          pvsRibbonId = direct.ribbonId;
          pvsBytes = ribbonArchive.read(direct.name);
        } else {
          const currentStats = readTrackGeoStats(ribbonArchive);
          const directory = dirname(layout.ribbonZip);
          const siblings = readdirSync(directory)
            .filter(name => /^ribbon_\d{2}\.zip$/i.test(name))
            .sort();
          let bestScore = Infinity;
          for (const sibling of siblings) {
            const siblingPath = join(directory, sibling);
            if (siblingPath.toLowerCase() === layout.ribbonZip.toLowerCase()) continue;
            const siblingRibbon = sibling.match(/^ribbon_(\d{2})\.zip$/i)![1]!;
            const siblingArchive = FmArchive.open(siblingPath, dedupeStore ? { dedupe: dedupeStore } : undefined);
            try {
              const member = findPvsMember(siblingArchive, layout.venue, siblingRibbon);
              if (!member) continue;
              const stats = readTrackGeoStats(siblingArchive);
              const score = currentStats && stats
                ? Math.abs(stats.length - currentStats.length) + Math.abs(stats.count - currentStats.count) * 0.01
                : stats ? 1 : 1e9;
              if (score >= bestScore) continue;
              bestScore = score;
              pvsRibbonId = member.ribbonId;
              pvsBytes = siblingArchive.read(member.name);
            } finally {
              siblingArchive.close();
            }
          }
        }
        if (!pvsBytes) throw new Error("FM ribbon has no PVS member");
      } finally {
        ribbonArchive.close();
      }
    } finally {
      binArchive.close();
    }
  } finally {
    dedupeStore?.close();
  }

  const dedupe = archiveIdentity(dedupeFile) !== undefined ? dedupeFile : undefined;
  const manifestPending = decodeOnPool<FmManifestInput, AssetManifestRibbon>(
    "fm-venue-manifest",
    { binZip: layout.binZip, dedupe, ribbonId: pvsRibbonId },
    "background",
  );
  const metaPending = Promise.all(splitMembers([...memberSizes.keys()]).map(part =>
    decodeOnPool<FmMetaInput, FmMetaResult>("fm-venue-meta", { binZip: layout.binZip, dedupe, members: part })));
  const pvs = decodePvs(pvsBytes);
  const [manifest, metaResults] = await Promise.all([manifestPending, metaPending]);
  const metaByMember = new Map<string, FmModelMeta>();
  for (const result of metaResults) for (const model of result.models) metaByMember.set(model.member, model);

  const byIndex = new Map<number, PvsRecord>();
  for (const record of pvs.records) byIndex.set(record.index, record);
  const stats: FmVenueStats = {
    instances: 0,
    placements: 0,
    meshCount: 0,
    triangles: 0,
    pvsRecords: pvs.records.length,
    unresolved: 0,
    unresolvedGuids: 0,
    missingModelbinInstances: 0,
    failedModelInstances: 0,
    helperOnlyInstances: 0,
    invalidTransforms: 0,
    failedModels: 0,
  };

  const headRefs: { member: string; matrix3: Float32Array; position: [number, number, number] }[] = [];
  const memberCounts = new Map<string, number>();
  for (const record of pvs.records) {
    if (record.prev !== 0xffffffff) {
      const previous = byIndex.get(record.prev);
      if (previous && previous.guid === record.guid) continue;
    }
    let best: PvsRecord | undefined;
    let bestRank = Infinity;
    const visited = new Set<number>();
    let cursor: PvsRecord | undefined = record;
    while (cursor && !visited.has(cursor.index) && visited.size < 64) {
      visited.add(cursor.index);
      const modelName = manifest.models.get(cursor.index);
      const guid = manifest.guids.get(cursor.index);
      if (modelName && guid && guid.toLowerCase() === cursor.guid.toLowerCase()) {
        const lod = manifest.lods.get(cursor.index);
        const rank = lod === null || lod === undefined ? 1000 : lod;
        if (!best || rank < bestRank) {
          best = cursor;
          bestRank = rank;
        }
      }
      if (cursor.next === 0xffffffff) break;
      const next = byIndex.get(cursor.next);
      if (!next || next.guid !== record.guid) break;
      cursor = next;
    }
    if (!best) {
      stats.unresolvedGuids++;
      continue;
    }
    const modelName = manifest.models.get(best.index)!;
    const member = lowerEntries.get(modelName.toLowerCase()) ?? lowerBase.get(modelName.toLowerCase());
    if (!member) {
      stats.missingModelbinInstances++;
      continue;
    }
    let finite = true;
    for (const value of best.matrix3) if (!Number.isFinite(value)) finite = false;
    for (const value of best.position) if (!Number.isFinite(value)) finite = false;
    if (!finite) {
      stats.invalidTransforms++;
      continue;
    }
    headRefs.push({ member, matrix3: best.matrix3, position: best.position });
    memberCounts.set(member, (memberCounts.get(member) ?? 0) + 1);
  }

  const members = [...memberCounts.keys()];

  const models: RawModel[] = [];
  const modelByMember = new Map<string, number>();
  const fogModels = new Map<string, FmBounds>();
  for (const member of members) {
    const meta = metaByMember.get(member);
    const count = memberCounts.get(member) ?? 0;
    if (!meta || meta.error || !meta.bbox || !meta.meshes) {
      stats.failedModels++;
      stats.failedModelInstances += count;
      continue;
    }
    const meshes: RawMesh[] = [];
    for (const index of selectedRenderMeshes(meta.meshes)) {
      const meshMeta = meta.meshes[index]!;
      const material = classifyFmMaterial(meshMeta.material);
      if (!material) continue;
      meshes.push({ index, material, triangles: meshMeta.triangles });
    }
    if (meshes.length === 0) {
      stats.helperOnlyInstances += count;
      if (meta.meshes.every(mesh => !mesh.material || isFmHelperMaterial(mesh.material)) && meta.meshes.some(mesh => /fog/i.test(mesh.name ?? ""))) {
        fogModels.set(member, meta.bbox);
      }
      continue;
    }
    const modelIndex = models.length;
    modelByMember.set(member, modelIndex);
    models.push({
      member,
      bbox: meta.bbox,
      meshes,
      triangles: meshes.reduce((sum, mesh) => sum + mesh.triangles, 0),
      roadBounds: meta.roadBounds && finiteBounds(meta.roadBounds) ? meta.roadBounds : undefined,
    });
  }

  const instances: RawInstance[] = [];
  const fogBounds: FmBounds[] = [];
  for (const head of headRefs) {
    const fogBox = fogModels.get(head.member);
    if (fogBox) {
      const a = head.matrix3;
      const [px, py, pz] = head.position;
      const matrix = [a[0]!, a[3]!, a[6]!, a[1]!, a[4]!, a[7]!, a[2]!, a[5]!, a[8]!, px, py, pz] as const;
      fogBounds.push(transformBounds(matrix, fogBox));
      continue;
    }
    const modelIndex = modelByMember.get(head.member);
    if (modelIndex === undefined) continue;
    const matrix = head.matrix3;
    const det = determinant3(matrix[0]!, matrix[3]!, matrix[6]!, matrix[1]!, matrix[4]!, matrix[7]!, matrix[2]!, matrix[5]!, matrix[8]!);
    if (!Number.isFinite(det)) {
      stats.invalidTransforms++;
      continue;
    }
    instances.push({ modelIndex, matrix3: matrix, position: head.position });
    stats.instances++;
    stats.triangles += models[modelIndex]!.triangles;
  }
  stats.unresolved = stats.unresolvedGuids + stats.missingModelbinInstances + stats.failedModelInstances;
  return { models, instances, stats, fogBounds };
}

function rawVenue(root: string, layout: FmLayout): Promise<RawVenue> {
  const key = rawKey(layout);
  const existing = rawCache.get(key);
  if (existing) {
    rawCache.delete(key);
    rawCache.set(key, existing);
    return existing;
  }
  const pending = buildRawVenue(root, layout);
  rawCache.set(key, pending);
  if (rawCache.size > 2) {
    const oldest = rawCache.keys().next().value;
    if (oldest !== undefined && oldest !== key) rawCache.delete(oldest);
  }
  pending.catch(() => {
    if (rawCache.get(key) === pending) rawCache.delete(key);
  });
  return pending;
}

function buildVenue(root: string, layout: FmLayout, raw: RawVenue, mirrorX: boolean): FmVenueIndex {
  const sx = mirrorX ? -1 : 1;
  const sz = mirrorX ? 1 : -1;
  const materialIds = new Map<string, number>();
  const materials: Blob[] = [];
  function materialId(info: FmMaterialInfo): number {
    const key = `${info.tint.join(",")}|${info.transparent ? 1 : 0}`;
    let id = materialIds.get(key);
    if (id === undefined) {
      id = materials.length;
      materialIds.set(key, id);
      materials.push(packet(() => ({
        doubleSide: true,
        ...(info.transparent ? { transparent: true } : {}),
        tint: info.tint,
      })));
    }
    return id;
  }

  const meshes: FmMeshResource[] = [];
  const meshKinds: FmMaterialKind[] = [];
  const meshIds = new Map<string, number>();
  const cells = new Map<string, Map<number, number[]>>([["base", new Map()]]);
  const baseParts: (FmBasePart & { tile: string })[] = [];
  const cellBounds: Record<string, FmBounds> = {};
  let roadBounds = emptyBounds();
  let allBounds = emptyBounds();
  let placements = 0;

  for (const instance of raw.instances) {
    const model = raw.models[instance.modelIndex]!;
    const a = instance.matrix3;
    const [px, py, pz] = instance.position;
    const m0 = sx * a[0]!;
    const m1 = a[3]!;
    const m2 = sz * a[6]!;
    const m4 = sx * a[1]!;
    const m5 = a[4]!;
    const m6 = sz * a[7]!;
    const m8 = sx * a[2]!;
    const m9 = a[5]!;
    const m10 = sz * a[8]!;
    const tx = sx * px;
    const ty = py;
    const tz = sz * pz;
    const det = determinant3(m0, m1, m2, m4, m5, m6, m8, m9, m10);
    const reverse = det < 0;
    const transform = [m0, m1, m2, m4, m5, m6, m8, m9, m10, tx, ty, tz] as const;
    const worldBox = transformBounds(transform, model.bbox);
    includeBounds(allBounds, worldBox);
    const originCell = `${Math.floor(tx / CELL_SIZE)},${Math.floor(tz / CELL_SIZE)}`;
    for (const mesh of model.meshes) {
      const info = mesh.material;
      placements++;
      if (info.road && model.roadBounds) {
        includeBounds(roadBounds, transformBounds(transform, model.roadBounds));
      }
      if (info.base) {
        baseParts.push({
          tile: `${Math.floor(tx / BASE_TILE_SIZE)},${Math.floor(tz / BASE_TILE_SIZE)}`,
          member: model.member,
          meshIndex: mesh.index,
          material: materialId(info),
          ...(info.kerb ? { kerb: true as const } : {}),
          transform: [...transform],
        });
        continue;
      }
      const cell = originCell;
      const resourceKey = `${instance.modelIndex}:${mesh.index}:${reverse ? 1 : 0}`;
      let meshId = meshIds.get(resourceKey);
      if (meshId === undefined) {
        meshId = meshes.length;
        meshIds.set(resourceKey, meshId);
        meshes.push({
          member: model.member,
          meshIndex: mesh.index,
          reverse,
          material: materialId(info),
          ...(info.kerb ? { kerb: true } : {}),
          ...(info.tree ? { tree: true } : {}),
        });
        meshKinds.push(info.kind);
      }
      let batches = cells.get(cell);
      if (!batches) {
        batches = new Map();
        cells.set(cell, batches);
      }
      let floats = batches.get(meshId);
      if (!floats) {
        floats = [];
        batches.set(meshId, floats);
      }
      floats.push(m0, m1, m2, 0, m4, m5, m6, 0, m8, m9, m10, 0, tx, ty, tz, 1);
      const bounds = cellBounds[cell] ?? emptyBounds();
      includeBounds(bounds, worldBox);
      cellBounds[cell] = bounds;
    }
  }

  baseParts.sort((a, b) => a.tile < b.tile ? -1 : a.tile > b.tile ? 1 : a.member < b.member ? -1 : a.member > b.member ? 1 : 0);
  const baseBatches = cells.get("base")!;
  for (let start = 0; start < baseParts.length;) {
    let end = start + 1;
    while (end < baseParts.length && end - start < BASE_TILE_PARTS && baseParts[end]!.tile === baseParts[start]!.tile) end++;
    baseBatches.set(meshes.length, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    meshes.push({ parts: baseParts.slice(start, end).map(({ tile: _tile, ...part }) => part) });
    meshKinds.push("road");
    start = end;
  }

  if (placements === 0) throw new Error("Forza Motorsport venue has no geometry");
  if (!finiteBounds(roadBounds)) roadBounds = allBounds;

  const detailCells = [...cells.keys()].filter(id => id !== "base").sort();
  const cellIds = ["base", ...detailCells];
  const cellBuffers = new Map<string, ArrayBuffer>();
  for (const id of cellIds) {
    const batches = cells.get(id)!;
    let size = 0;
    for (const floats of batches.values()) size += 8 + floats.length * 4;
    const buffer = new ArrayBuffer(size);
    const view = new DataView(buffer);
    let offset = 0;
    for (const [meshId, floats] of batches) {
      const count = floats.length / 16;
      view.setUint32(offset, meshId, true);
      view.setUint32(offset + 4, count, true);
      offset += 8;
      for (const value of floats) {
        view.setFloat32(offset, value, true);
        offset += 4;
      }
    }
    cellBuffers.set(id, buffer);
  }

  const stats: FmVenueStats = { ...raw.stats, placements, meshCount: meshes.length };
  const fogBounds = raw.fogBounds.map(bounds => {
    const xa = bounds[0] * sx;
    const xb = bounds[3] * sx;
    const za = bounds[2] * sz;
    const zb = bounds[5] * sz;
    return [Math.min(xa, xb), bounds[1], Math.min(za, zb), Math.max(xa, xb), bounds[4], Math.max(za, zb)] as FmBounds;
  });
  const dedupePath = fmDedupePath(root);
  const dedupe = archiveIdentity(dedupePath) !== undefined ? dedupePath : undefined;
  return {
    binZip: layout.binZip,
    dedupe,
    directory: {
      cellSize: CELL_SIZE,
      cells: cellIds,
      cellBounds,
      meshCount: meshes.length,
      placements,
      roadBounds,
    },
    cells: cellBuffers,
    meshes,
    meshKinds,
    materials,
    stats,
    fogBounds,
  };
}

export async function fmVenueIndex(root: string, layout: FmLayout, mirrorX = fmMirrorsX(layout.ordinal)): Promise<FmVenueIndex> {
  const key = `${rawKey(layout)}|${mirrorX ? 1 : 0}`;
  const cached = layoutCache.get(key);
  if (cached) {
    layoutCache.delete(key);
    layoutCache.set(key, cached);
    return cached;
  }
  const raw = await rawVenue(root, layout);
  const index = buildVenue(root, layout, raw, mirrorX);
  layoutCache.set(key, index);
  if (layoutCache.size > 2) {
    const oldest = layoutCache.keys().next().value;
    if (oldest !== undefined) layoutCache.delete(oldest);
  }
  return index;
}

export function fmVenueDiagnostics(
  layout: FmLayout,
  mirrorX = fmMirrorsX(layout.ordinal),
): { stats: FmVenueStats; meshKinds: FmMaterialKind[]; fogBounds: FmBounds[] } | undefined {
  const index = layoutCache.get(`${rawKey(layout)}|${mirrorX ? 1 : 0}`);
  return index ? { stats: index.stats, meshKinds: index.meshKinds, fogBounds: index.fogBounds } : undefined;
}

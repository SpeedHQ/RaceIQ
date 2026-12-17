import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { FmArchive } from "./zip";
import type { FmDedupe } from "./dedupe";
import { readBurgChunks } from "./burg";
import { packGlbContainer } from "../scene-engine/glb-container";
import { decodeModelbin, type DecodedModelbin, type Vec3 } from "./modelbin";

const CAR_ARCHIVE_DIR = ["media", "pcfamily", "cars"];
const WHEEL_ARCH_GAP = 0.04;
const FALLBACK_RADIUS = 0.33;
const FALLBACK_WIDTH = 0.25;

type AxleWheel = "FL" | "FR" | "RL" | "RR";

interface CarOrigin {
  sourceCenterX: number;
  sourceCenterZ: number;
  groundY: number;
}

interface InstalledChassis {
  halfWheelbase: number;
  halfFrontTrack: number;
  halfRearTrack: number;
  bodyLength: number;
  wheelCenters: Vec3[];
  frontTireRadius: number;
  rearTireRadius: number;
  frontTireWidth: number;
  rearTireWidth: number;
}

export interface MeasuredWheel {
  key: AxleWheel;
  center: Vec3;
  radius: number;
  width: number;
}

interface CarbinRecord {
  path: string;
  matrix: number[];
  flags: number;
  bone: string;
}

interface CarMesh {
  material: string;
  positions: Float32Array;
  indices: Uint32Array;
}

interface ConvertedMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readSizeReportOrdinal(bytes: Uint8Array): number | undefined {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
  const match = /<Part\b(?=[^>]*\bName="CarBody")[^>]*\bID="(\d+)"/.exec(text);
  if (!match) return undefined;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? Math.floor(id / 1000) : undefined;
}

function readSkeletonBoneNames(bytes: Uint8Array): Set<string> {
  const chunk = readBurgChunks(bytes).find(candidate => candidate.tag === "Skel");
  if (!chunk) throw new Error("FM car: skeleton missing Skel chunk");
  const view = new DataView(bytes.buffer, bytes.byteOffset + chunk.offset, chunk.size);
  if (chunk.size < 2) throw new Error("FM car: skeleton chunk too small");
  let offset = 2;
  const count = view.getUint16(0, true);
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (offset + 4 > chunk.size) throw new Error("FM car: skeleton bone name out of bounds");
    const nameLength = view.getUint32(offset, true);
    offset += 4;
    if (nameLength > 256 || offset + nameLength + 70 > chunk.size) {
      throw new Error("FM car: skeleton bone record out of bounds");
    }
    let name = "";
    for (let k = 0; k < nameLength; k++) name += String.fromCharCode(bytes[chunk.offset + offset + k]!);
    names.add(name);
    offset += nameLength + 70;
  }
  return names;
}

function readPrintableAscii(bytes: Uint8Array, start: number, length: number): string | undefined {
  let text = "";
  for (let k = 0; k < length; k++) {
    const code = bytes[start + k]!;
    if (code < 0x20 || code > 0x7e) return undefined;
    text += String.fromCharCode(code);
  }
  return text;
}

function readFiniteMatrix(view: DataView, offset: number): number[] | undefined {
  const matrix: number[] = [];
  let finite = true;
  for (let k = 0; k < 16; k++) {
    const value = view.getFloat32(offset + k * 4, true);
    if (!Number.isFinite(value)) finite = false;
    matrix.push(value);
  }
  return finite ? matrix : undefined;
}

function readCarbinRecord(bytes: Uint8Array, view: DataView, i: number, bones: ReadonlySet<string>): { record: CarbinRecord; next: number } | undefined {
  const pathLength = view.getUint32(i, true);
  if (pathLength < 8 || pathLength >= 260 || i + 4 + pathLength > bytes.length) return undefined;
  const path = readPrintableAscii(bytes, i + 4, pathLength);
  if (path === undefined || !path.endsWith(".modelbin") || !path.startsWith("game:\\media\\cars\\")) return undefined;
  const end = i + 4 + pathLength;
  if (end + 70 > bytes.length) return undefined;
  const matrix = readFiniteMatrix(view, end);
  const flags = view.getUint16(end + 64, true);
  const boneLength = view.getUint32(end + 66, true);
  if (!matrix || boneLength <= 0 || boneLength >= 64 || end + 70 + boneLength > bytes.length) return undefined;
  const bone = readPrintableAscii(bytes, end + 70, boneLength);
  if (bone === undefined || !(bones.has(bone) || bone === "<root>")) return undefined;
  return { record: { path, matrix, flags, bone }, next: end + 70 + boneLength };
}

function parseCarbin(bytes: Uint8Array, bones: ReadonlySet<string>): CarbinRecord[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const records: CarbinRecord[] = [];
  let i = 0;
  while (i + 4 <= bytes.length) {
    const found = readCarbinRecord(bytes, view, i, bones);
    if (found) {
      records.push(found.record);
      i = found.next;
    } else {
      i++;
    }
  }
  return records;
}

function normalizeCarPath(path: string): string {
  const marker = "game:\\media\\cars\\";
  let rest = path.startsWith(marker) ? path.slice(marker.length) : path;
  rest = rest.replace(/\\/g, "/");
  const slash = rest.indexOf("/");
  return slash >= 0 ? rest.slice(slash + 1) : rest;
}

function selectStockParts(entries: readonly string[]): string[] {
  return entries.filter(name => {
    const lower = name.replace(/\\/g, "/").toLowerCase();
    // Some variants keep stock exterior under scene/_library/scene/<variant>/Scene/exterior.
    if (!/(?:^|\/)exterior\//.test(lower) || !lower.endsWith("_a.modelbin")) return false;
    if (lower.endsWith("__slod.modelbin")) return false;
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    return !base.includes("custom");
  }).sort();
}

function wheelKeyFromBone(bone: string): AxleWheel | undefined {
  const match = /^(?:spindle|hub)(LF|RF|LR|RR)$/i.exec(bone);
  if (!match) return undefined;
  switch (match[1]!.toUpperCase()) {
    case "LF": return "FL";
    case "RF": return "FR";
    case "LR": return "RL";
    default: return "RR";
  }
}

function parseWheelTransforms(records: readonly CarbinRecord[]): { key: AxleWheel; center: Vec3 }[] {
  const centers: Vec3[] = [];
  for (const record of records) {
    if (!wheelKeyFromBone(record.bone)) continue;
    const lowerPath = normalizeCarPath(record.path).toLowerCase();
    if (!/(^|\/)wheels\//.test(lowerPath) || !lowerPath.endsWith(".modelbin") || lowerPath.includes("__slod")) continue;
    const center: Vec3 = [record.matrix[12]!, record.matrix[13]!, record.matrix[14]!];
    if (!center.every(Number.isFinite)) throw new Error(`FM car: non-finite wheel transform for ${record.bone}`);
    centers.push(center);
  }
  if (centers.length !== 4) throw new Error(`FM car: expected 4 wheel transforms, found ${centers.length}`);
  const byX = [...centers].sort((a, b) => a[0] - b[0]);
  const left = byX.slice(0, 2).sort((a, b) => b[2] - a[2]);
  const right = byX.slice(2).sort((a, b) => b[2] - a[2]);
  return [
    { key: "FL", center: left[0]! },
    { key: "FR", center: right[0]! },
    { key: "RL", center: left[1]! },
    { key: "RR", center: right[1]! },
  ];
}

function rotorLocalCenter(decoded: DecodedModelbin): Vec3 {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const mesh of decoded.meshes) {
    const positions = mesh.positions;
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[i + axis]!;
        if (value < min[axis]!) min[axis] = value;
        if (value > max[axis]!) max[axis] = value;
      }
    }
  }
  if (![...min, ...max].every(Number.isFinite)) throw new Error("FM car: invalid rotor geometry bounds");
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

function archVertexHeight(positions: Float32Array, i: number, side: number, ty: number, tz: number): number | undefined {
  const x = positions[i]!;
  if (x * side <= 0.78 || Math.abs(x) > 1.05) return undefined;
  const y = positions[i + 1]!;
  if (y <= ty + 0.10 || y >= ty + 0.70) return undefined;
  return Math.abs(positions[i + 2]! - tz) > 0.08 ? undefined : y;
}

function wheelArchRadius(center: Vec3, bodyPositions: readonly Float32Array[]): number | undefined {
  const [tx, ty, tz] = center;
  const side = tx >= 0 ? 1 : -1;
  let archTop = Infinity;
  for (const positions of bodyPositions) {
    for (let i = 0; i < positions.length; i += 3) {
      const y = archVertexHeight(positions, i, side, ty, tz);
      if (y !== undefined && y < archTop) archTop = y;
    }
  }
  if (!Number.isFinite(archTop)) return undefined;
  const candidate = archTop - ty - WHEEL_ARCH_GAP;
  return candidate >= 0.24 && candidate <= 0.40 ? candidate : undefined;
}

export function canonicalCarPoint(point: Vec3, origin: CarOrigin): Vec3 {
  return [point[2] - origin.sourceCenterZ, point[1] - origin.groundY, point[0] - origin.sourceCenterX];
}

function computeCarNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const ia = indices[t]! * 3;
    const ib = indices[t + 1]! * 3;
    const ic = indices[t + 2]! * 3;
    const ax = positions[ia]!, ay = positions[ia + 1]!, az = positions[ia + 2]!;
    const e1x = positions[ib]! - ax, e1y = positions[ib + 1]! - ay, e1z = positions[ib + 2]! - az;
    const e2x = positions[ic]! - ax, e2y = positions[ic + 1]! - ay, e2z = positions[ic + 2]! - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    normals[ia] = normals[ia]! + nx;
    normals[ia + 1] = normals[ia + 1]! + ny;
    normals[ia + 2] = normals[ia + 2]! + nz;
    normals[ib] = normals[ib]! + nx;
    normals[ib + 1] = normals[ib + 1]! + ny;
    normals[ib + 2] = normals[ib + 2]! + nz;
    normals[ic] = normals[ic]! + nx;
    normals[ic + 1] = normals[ic + 1]! + ny;
    normals[ic + 2] = normals[ic + 2]! + nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i]!, y = normals[i + 1]!, z = normals[i + 2]!;
    const length = Math.hypot(x, y, z);
    if (length > 0 && Number.isFinite(length)) {
      normals[i] = x / length;
      normals[i + 1] = y / length;
      normals[i + 2] = z / length;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
  return normals;
}

export function canonicalizeCarGeometry(
  positions: Float32Array,
  indices: Uint32Array,
  origin: CarOrigin,
): ConvertedMesh {
  const canonical = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    canonical[i] = positions[i + 2]! - origin.sourceCenterZ;
    canonical[i + 1] = positions[i + 1]! - origin.groundY;
    canonical[i + 2] = positions[i]! - origin.sourceCenterX;
  }
  const reversed = new Uint32Array(indices.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    reversed[t] = indices[t]!;
    reversed[t + 1] = indices[t + 2]!;
    reversed[t + 2] = indices[t + 1]!;
  }
  return { positions: canonical, normals: computeCarNormals(canonical, reversed), indices: reversed };
}

export function buildCarChassis(
  wheels: readonly MeasuredWheel[],
  bodyLength: number,
  groundY: number,
): { chassis: InstalledChassis; origin: CarOrigin } {
  const byKey = new Map<AxleWheel, MeasuredWheel>();
  for (const wheel of wheels) {
    if (byKey.has(wheel.key)) throw new Error(`FM car: duplicate wheel ${wheel.key}`);
    byKey.set(wheel.key, wheel);
  }
  const ordered = (["FL", "FR", "RL", "RR"] as const).map(key => {
    const wheel = byKey.get(key);
    if (!wheel) throw new Error(`FM car: missing wheel ${key}`);
    return wheel;
  });
  const sourceCenterX = ordered.reduce((sum, wheel) => sum + wheel.center[0], 0) / 4;
  const sourceCenterZ = ordered.reduce((sum, wheel) => sum + wheel.center[2], 0) / 4;
  if (!Number.isFinite(sourceCenterX) || !Number.isFinite(sourceCenterZ) || !Number.isFinite(groundY)) {
    throw new Error("FM car: invalid wheel origin");
  }
  const origin: CarOrigin = { sourceCenterX, sourceCenterZ, groundY };
  const centers = ordered.map(wheel => canonicalCarPoint(wheel.center, origin));
  const [fl, fr, rl, rr] = centers as [Vec3, Vec3, Vec3, Vec3];
  const frontX = (fl[0] + fr[0]) / 2;
  const rearX = (rl[0] + rr[0]) / 2;
  const chassis: InstalledChassis = {
    halfWheelbase: Math.abs(frontX - rearX) / 2,
    halfFrontTrack: Math.abs(fr[2] - fl[2]) / 2,
    halfRearTrack: Math.abs(rr[2] - rl[2]) / 2,
    bodyLength,
    wheelCenters: centers,
    frontTireRadius: (ordered[0]!.radius + ordered[1]!.radius) / 2,
    rearTireRadius: (ordered[2]!.radius + ordered[3]!.radius) / 2,
    frontTireWidth: (ordered[0]!.width + ordered[1]!.width) / 2,
    rearTireWidth: (ordered[2]!.width + ordered[3]!.width) / 2,
  };
  const required = [
    chassis.halfWheelbase,
    chassis.halfFrontTrack,
    chassis.halfRearTrack,
    chassis.bodyLength,
    chassis.frontTireRadius,
    chassis.rearTireRadius,
    chassis.frontTireWidth,
    chassis.rearTireWidth,
  ];
  if (!required.every(value => Number.isFinite(value) && value > 0)) throw new Error("FM car: invalid chassis fields");
  if (!centers.every(center => center.every(Number.isFinite))) throw new Error("FM car: invalid wheel centers");
  return { chassis, origin };
}

function readCarMember(archive: FmArchive, lowerEntries: ReadonlyMap<string, string>, carbinPath: string): Uint8Array {
  const relative = normalizeCarPath(carbinPath).toLowerCase();
  const actual = lowerEntries.get(relative);
  if (!actual) throw new Error(`FM car: missing archive member ${relative}`);
  return archive.read(actual);
}

interface MergedPieces {
  vertices: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
  min: Vec3;
  max: Vec3;
}

function copyPieceVertices(piece: ConvertedMesh, vertices: Float32Array, vertexOffset: number, min: Vec3, max: Vec3): void {
  const pieceVertices = piece.positions.length / 3;
  for (let v = 0; v < pieceVertices; v++) {
    const source = v * 3;
    const target = (vertexOffset + v) * 6;
    for (let axis = 0; axis < 3; axis++) {
      const value = piece.positions[source + axis]!;
      vertices[target + axis] = value;
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
      const normal = piece.normals[source + axis]!;
      if (!Number.isFinite(value) || !Number.isFinite(normal)) throw new Error("FM car: non-finite geometry");
      vertices[target + 3 + axis] = normal;
    }
  }
}

function mergePieces(pieces: readonly ConvertedMesh[]): MergedPieces {
  let vertexCount = 0;
  let indexCount = 0;
  for (const piece of pieces) {
    vertexCount += piece.positions.length / 3;
    indexCount += piece.indices.length;
  }
  const vertices = new Float32Array(vertexCount * 6);
  const indices = new Uint32Array(indexCount);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const piece of pieces) {
    copyPieceVertices(piece, vertices, vertexOffset, min, max);
    for (let i = 0; i < piece.indices.length; i++) {
      indices[indexOffset + i] = piece.indices[i]! + vertexOffset;
    }
    vertexOffset += piece.positions.length / 3;
    indexOffset += piece.indices.length;
  }
  return { vertices, indices, vertexCount, indexCount, min, max };
}

function packCarGlb(groups: ReadonlyMap<string, ConvertedMesh[]>, chassis: InstalledChassis): Uint8Array {
  const materialNames = [...groups.keys()].sort();
  const chunks: Uint8Array[] = [];
  let binLength = 0;
  const emit = (bytes: Uint8Array): number => {
    const pad = (4 - (binLength % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      binLength += pad;
    }
    const byteOffset = binLength;
    chunks.push(bytes);
    binLength += bytes.byteLength;
    return byteOffset;
  };
  const bufferViews: { buffer: number; byteOffset: number; byteLength: number; byteStride?: number; target: number }[] = [];
  const accessors: {
    bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[];
  }[] = [];
  const materialIndex = new Map(materialNames.map((name, index) => [name, index]));
  const primitives = materialNames.map(name => {
    const { vertices, indices, vertexCount, indexCount, min, max } = mergePieces(groups.get(name)!);
    const vertexBytes = new Uint8Array(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    const vertexOffsetBytes = emit(vertexBytes);
    const vertexView = bufferViews.push({
      buffer: 0, byteOffset: vertexOffsetBytes, byteLength: vertices.byteLength, byteStride: 24, target: 34962,
    }) - 1;
    const indexBytes = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength);
    const indexOffsetBytes = emit(indexBytes);
    const indexView = bufferViews.push({
      buffer: 0, byteOffset: indexOffsetBytes, byteLength: indices.byteLength, target: 34963,
    }) - 1;
    const positionAccessor = accessors.push({
      bufferView: vertexView, componentType: 5126, count: vertexCount, type: "VEC3", min, max,
    }) - 1;
    const normalAccessor = accessors.push({
      bufferView: vertexView, byteOffset: 12, componentType: 5126, count: vertexCount, type: "VEC3",
    }) - 1;
    const indexAccessor = accessors.push({
      bufferView: indexView, componentType: 5125, count: indexCount, type: "SCALAR",
    }) - 1;
    return {
      attributes: { POSITION: positionAccessor, NORMAL: normalAccessor },
      indices: indexAccessor,
      material: materialIndex.get(name)!,
    };
  });
  if (binLength % 4) {
    chunks.push(new Uint8Array(4 - (binLength % 4)));
    binLength += 4 - (binLength % 4);
  }
  const materials = materialNames.map(name => ({
    name,
    doubleSided: true,
    pbrMetallicRoughness: {
      baseColorFactor: [0.62, 0.64, 0.68, 1],
      metallicFactor: 0.35,
      roughnessFactor: 0.45,
    },
  }));
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0], extras: { installedChassis: chassis } }],
    nodes: [{ mesh: 0 }],
    meshes: [{ name: "Forza Motorsport car body", primitives }],
    materials,
    buffers: [{ byteLength: binLength }],
    bufferViews,
    accessors,
  }));
  return packGlbContainer(json, binLength, (glb, binOffset) => {
    let cursor = binOffset;
    for (const chunk of chunks) {
      glb.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
  });
}

export function fmCarIndex(root: string): Map<number, string> {
  const carsDirectory = join(resolve(root), ...CAR_ARCHIVE_DIR);
  const byOrdinal = new Map<number, string>();
  for (const fileName of readdirSync(carsDirectory).sort()) {
    const lower = fileName.toLowerCase();
    if (!lower.endsWith(".zip") || lower.startsWith("_library")) continue;
    const path = resolve(carsDirectory, fileName);
    let archive: FmArchive | undefined;
    try {
      archive = FmArchive.open(path);
      const ordinal = readSizeReportOrdinal(archive.read("SizeReport.xml"));
      if (ordinal !== undefined && !byOrdinal.has(ordinal)) byOrdinal.set(ordinal, path);
    } catch {
      // One unreadable archive must not hide every other installed car.
    } finally {
      archive?.close();
    }
  }
  return byOrdinal;
}

type WheelTransform = ReturnType<typeof parseWheelTransforms>[number];

function nearestRotorRecords(carbinRecords: readonly CarbinRecord[], wheels: readonly WheelTransform[]): Map<AxleWheel, CarbinRecord> {
  const rotorByCorner = new Map<AxleWheel, CarbinRecord>();
  for (const record of carbinRecords) {
    if (!wheelKeyFromBone(record.bone)) continue;
    const lowerPath = normalizeCarPath(record.path).toLowerCase();
    if (!lowerPath.includes("/rotors/") || !lowerPath.endsWith(".modelbin") || lowerPath.includes("__slod")) continue;
    const rx = record.matrix[12]!, rz = record.matrix[14]!;
    let nearest: { key: AxleWheel; distance: number } | undefined;
    for (const wheel of wheels) {
      const distance = (wheel.center[0] - rx) ** 2 + (wheel.center[2] - rz) ** 2;
      if (!nearest || distance < nearest.distance) nearest = { key: wheel.key, distance };
    }
    if (nearest && !rotorByCorner.has(nearest.key)) rotorByCorner.set(nearest.key, record);
  }
  return rotorByCorner;
}

interface BodyGeometry {
  meshes: CarMesh[];
  positions: Float32Array[];
  min: Vec3;
  max: Vec3;
}

function extendBounds(positions: Float32Array, min: Vec3, max: Vec3): void {
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i + axis]!;
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
    }
  }
}

function collectBodyGeometry(archive: FmArchive, stockParts: readonly string[]): BodyGeometry {
  const body: BodyGeometry = { meshes: [], positions: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const partName of stockParts) {
    const bytes = archive.read(partName);
    if (!readBurgChunks(bytes).some(chunk => chunk.tag === "Mesh")) continue;
    const decoded = decodeModelbin(bytes);
    const highestDetail = Math.min(...decoded.meshes.map(mesh => mesh.lod));
    for (const mesh of decoded.meshes) {
      if (mesh.lod !== highestDetail) continue;
      body.positions.push(mesh.positions);
      extendBounds(mesh.positions, body.min, body.max);
      body.meshes.push({ material: mesh.material && mesh.material.length ? mesh.material : "default", positions: mesh.positions, indices: mesh.indices });
    }
  }
  if (body.meshes.length === 0) throw new Error("FM car: no stock exterior geometry");
  if (![...body.min, ...body.max].every(Number.isFinite)) throw new Error("FM car: invalid body bounds");
  return body;
}

function resolveWheelGround(wheels: readonly WheelTransform[], bodyPositions: readonly Float32Array[]): { groundY: number; radii: number[] } {
  const archRadii = wheels.map(wheel => wheelArchRadius(wheel.center, bodyPositions));
  const archGround = archRadii.flatMap((radius, index) => radius === undefined ? [] : [wheels[index]!.center[1] - radius]);
  const radii = wheels.map(() => FALLBACK_RADIUS);
  if (archGround.length === 0) {
    return { groundY: Math.min(...wheels.map((wheel, index) => wheel.center[1] - radii[index]!)), radii };
  }
  const groundY = Math.min(...archGround);
  for (let i = 0; i < wheels.length; i++) radii[i] = clamp(wheels[i]!.center[1] - groundY, 0.20, 0.45);
  return { groundY, radii };
}

function axleOf(key: AxleWheel): "F" | "R" {
  return key === "FL" || key === "FR" ? "F" : "R";
}

function measureRotorWidths(
  archive: FmArchive,
  lowerEntries: ReadonlyMap<string, string>,
  wheels: readonly WheelTransform[],
  rotorByCorner: ReadonlyMap<AxleWheel, CarbinRecord>,
): { F?: number; R?: number } {
  const widthRawByAxle: { F?: number; R?: number } = {};
  const rotorCenters = new Map<string, Vec3>();
  for (const wheel of wheels) {
    const rotorRecord = rotorByCorner.get(wheel.key);
    if (!rotorRecord) continue;
    const relative = normalizeCarPath(rotorRecord.path).toLowerCase();
    let localCenter = rotorCenters.get(relative);
    if (!localCenter) {
      localCenter = rotorLocalCenter(decodeModelbin(readCarMember(archive, lowerEntries, rotorRecord.path)));
      rotorCenters.set(relative, localCenter);
    }
    const matrix = rotorRecord.matrix;
    const rotorCenterX = matrix[0]! * localCenter[0] + matrix[4]! * localCenter[1] + matrix[8]! * localCenter[2] + matrix[12]!;
    const rawWidth = 2 * Math.abs(wheel.center[0] - rotorCenterX);
    if (rawWidth >= 0.12 && rawWidth <= 0.50) {
      const axle = axleOf(wheel.key);
      widthRawByAxle[axle] = Math.max(widthRawByAxle[axle] ?? 0, rawWidth);
    }
  }
  return widthRawByAxle;
}

function groupByMaterial(meshes: readonly CarMesh[], origin: CarOrigin): Map<string, ConvertedMesh[]> {
  const groups = new Map<string, ConvertedMesh[]>();
  for (const mesh of meshes) {
    const converted = canonicalizeCarGeometry(mesh.positions, mesh.indices, origin);
    const list = groups.get(mesh.material) ?? [];
    list.push(converted);
    groups.set(mesh.material, list);
  }
  return groups;
}

export function fmCarGlb(carZip: string, dedupe: FmDedupe, _root: string): Uint8Array | undefined {
  const archive = FmArchive.open(carZip, { dedupe });
  try {
    const entries = [...archive.entries().keys()];
    const stockParts = selectStockParts(entries);
    if (stockParts.length === 0) return undefined;
    const lowerEntries = new Map(entries.map(name => [name.toLowerCase(), name]));
    const skeletonName = entries.find(name => /skeleton\.modelbin$/i.test(name));
    const carbinName = entries.find(name => /^[^/\\]+\.carbin$/i.test(name));
    if (!skeletonName || !carbinName) throw new Error(`FM car: missing skeleton or carbin in ${carZip}`);
    const bones = readSkeletonBoneNames(archive.read(skeletonName));
    const carbinRecords = parseCarbin(archive.read(carbinName), bones);
    const wheels = parseWheelTransforms(carbinRecords);
    const rotorByCorner = nearestRotorRecords(carbinRecords, wheels);
    const body = collectBodyGeometry(archive, stockParts);
    const bodyLength = body.max[2] - body.min[2];
    const { groundY, radii } = resolveWheelGround(wheels, body.positions);
    const widthRawByAxle = measureRotorWidths(archive, lowerEntries, wheels, rotorByCorner);
    const measuredWheels: MeasuredWheel[] = wheels.map((wheel, index) => ({
      key: wheel.key,
      center: wheel.center,
      radius: radii[index]!,
      width: clamp(widthRawByAxle[axleOf(wheel.key)] ?? FALLBACK_WIDTH, 0.21, 0.36),
    }));
    const { chassis, origin } = buildCarChassis(measuredWheels, bodyLength, groundY);
    return packCarGlb(groupByMaterial(body.meshes, origin), chassis);
  } finally {
    archive.close();
  }
}

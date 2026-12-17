import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fmMirrorsX } from "@raceiq/game-fm-2023-metadata/racing/tracks/frame";
import { fmCarIndex } from "../server/fm-scene/car-glb";
import { fmDirectoryOverride, fmDedupePath, fmGameRoots, fmTracksDirectory } from "../server/fm-scene/install";
import { fmLayoutIndex, type FmLayout } from "../server/fm-scene/layouts";
import { fmVenueDiagnostics, type FmVenueStats } from "../server/fm-scene/venue";
import { fmSceneRoutes } from "../server/fm-scene-routes";
import { FmArchive, FmDedupe } from "../server/fm-scene/index";

interface TrackGeo {
  count: number;
  x: Float64Array;
  z: Float64Array;
  altitude: Float64Array;
}

interface RoadGapMetrics {
  waypoints: number;
  matchedWaypoints: number;
  roadTriangles: number;
  medianAbsGapM: number | null;
  medianSignedGapM: number | null;
  medianHorizontalM: number | null;
  p90AbsGapM: number | null;
  p95AbsGapM: number | null;
  maxAbsGapM: number | null;
}

interface CoverageMetrics {
  cellSizeM: number;
  targetCells: number;
  coveredCells: number;
  terrainOnlyCells: number;
  coveragePct: number;
  groundCoveragePct: number;
  terrainOnlyPct: number;
  fogVolumes: { bounds: number[]; targetCells: number; coveredCells: number; coveragePct: number; groundCells: number; terrainCells: number }[];
  outsideFogTargetCells: number;
  outsideFogCoveredCells: number;
  outsideFogCoveragePct: number;
  missingBbox: number[] | null;
  missingMinDistM: number | null;
  missingMaxDistM: number | null;
  coveragePctByRadius: Record<string, number>;
  rawCoveragePct: number;
  excludedVoidCells: number;
  inWorldTargetCells: number;
  missingGeometryCells: number;
}

interface LayoutAudit {
  ordinal: number;
  venue: string;
  ribbon: string;
  mirrorX: boolean;
  status: number;
  error?: string;
  coldVenueMs: number;
  rssStartMB: number;
  rssPeakMB: number;
  rssGrowthMB: number;
  rssAfterVenueMB: number;
  rssAfterCellsMB: number;
  rssAfterMeshesMB: number;
  instances: number;
  placements: number;
  meshCount: number;
  triangles: number;
  unresolved: number;
  stats?: FmVenueStats;
  manifestFailedModels: number;
  manifestFailedInstances: number;
  cellFailures: number;
  meshFailures: number;
  decodeFailures: number;
  meshResources: number;
  meshP50Ms: number | null;
  meshP95Ms: number | null;
  meshMaxMs: number | null;
  roadGap: RoadGapMetrics | null;
  coverage: CoverageMetrics | null;
  bytesFetched: number;
  cells: number;
}

interface CarAudit {
  ordinal: number;
  status: number;
  bytes: number;
  ms: number;
  bodyLength?: number;
  halfWheelbase?: number;
  expectedWheelbase?: number;
  wheelbaseMatches?: boolean;
  installedChassisOk?: boolean;
  error?: string;
}

interface GlbJson {
  scenes?: { extras?: { installedChassis?: Record<string, unknown> } }[];
  meshes?: { primitives?: { attributes?: { POSITION?: number } }[] }[];
  accessors?: { min?: number[]; max?: number[] }[];
}

function carDimensionsByOrdinal(): Map<number, number> {
  const map = new Map<number, number>();
  const path = join(import.meta.dir, "../../game-fm-2023-metadata/src/car-dimensions.csv");
  if (!existsSync(path)) return map;
  const lines = readFileSync(path, "utf8").trim().split(/\r?\n/);
  const header = lines.shift()?.split(",") ?? [];
  const ordinalIndex = header.indexOf("ordinal");
  const wheelbaseIndex = header.indexOf("wheelbase");
  if (ordinalIndex < 0 || wheelbaseIndex < 0) return map;
  for (const line of lines) {
    const fields = line.split(",");
    const ordinal = Number(fields[ordinalIndex]);
    const wheelbase = Number(fields[wheelbaseIndex]);
    if (Number.isFinite(ordinal) && Number.isFinite(wheelbase)) map.set(ordinal, wheelbase);
  }
  return map;
}

const CHASSIS_FIELDS = ["halfWheelbase", "halfFrontTrack", "halfRearTrack", "bodyLength"];

function isPositiveNumber(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function positionBoundsX(gltf: GlbJson): { min: number; max: number }[] {
  const bounds: { min: number; max: number }[] = [];
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const accessorIndex = primitive.attributes?.POSITION;
      const accessor = accessorIndex === undefined ? undefined : gltf.accessors?.[accessorIndex];
      if (accessor?.min && accessor.max) bounds.push({ min: accessor.min[0]!, max: accessor.max[0]! });
    }
  }
  return bounds;
}

function glbBodyLength(gltf: GlbJson): number | undefined {
  const bounds = positionBoundsX(gltf);
  const minX = Math.min(...bounds.map(entry => entry.min));
  const maxX = Math.max(...bounds.map(entry => entry.max));
  return Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : undefined;
}

function validateCarGlb(buffer: ArrayBuffer, expectedWheelbase: number | undefined): { error?: string; bodyLength?: number; halfWheelbase?: number; wheelbaseMatches?: boolean; chassisOk: boolean } {
  const view = new DataView(buffer);
  if (buffer.byteLength < 20) return { error: "truncated GLB", chassisOk: false };
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "glTF") return { error: "invalid GLB magic", chassisOk: false };
  const jsonLength = view.getUint32(12, true);
  if (20 + jsonLength > buffer.byteLength) return { error: "truncated GLB JSON", chassisOk: false };
  let gltf: GlbJson;
  try {
    gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength))) as GlbJson;
  } catch (caught) {
    return { error: `invalid GLB JSON: ${caught instanceof Error ? caught.message : String(caught)}`, chassisOk: false };
  }
  const chassis = gltf.scenes?.[0]?.extras?.installedChassis;
  if (!chassis) return { error: "missing installedChassis", chassisOk: false };
  const invalidField = CHASSIS_FIELDS.find(field => !isPositiveNumber(chassis[field]));
  if (invalidField) return { error: `invalid installedChassis.${invalidField}`, chassisOk: false };
  const bodyLength = glbBodyLength(gltf);
  if (bodyLength === undefined) return { error: "missing body bbox", chassisOk: false };
  const halfWheelbase = chassis.halfWheelbase as number;
  const wheelbaseMatches = expectedWheelbase === undefined ? undefined : Math.abs(halfWheelbase * 2 - expectedWheelbase) / expectedWheelbase <= 0.05;
  return { bodyLength, halfWheelbase, wheelbaseMatches, chassisOk: true };
}

interface AuditReport {
  generatedAt: string;
  root: string;
  layouts: LayoutAudit[];
  cars: CarAudit[];
  summary: Record<string, unknown>;
}

const args = process.argv.slice(2);
const trackFilters: string[] = [];
let carFilter: string | undefined;
let limit = Infinity;
let skipCars = false;
let carsOnly = false;
let outPath = join(tmpdir(), "fm-impl", "audit.json");
for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "--track" || arg === "--only") {
    const value = args[++i];
    if (value) trackFilters.push(value.toLowerCase());
  } else if (arg === "--car") {
    carFilter = args[++i];
  } else if (arg === "--limit") {
    limit = Number(args[++i]);
  } else if (arg === "--out") {
    const value = args[++i];
    if (value) outPath = value;
  } else if (arg === "--no-cars") {
    skipCars = true;
  } else if (arg === "--cars-only") {
    carsOnly = true;
    skipCars = false;
  }
}

function findInstallRoot(): string | undefined {
  for (const root of fmGameRoots(fmDirectoryOverride())) {
    if (fmTracksDirectory(root)) return root;
  }
  return undefined;
}

function readGeoFields(data: Uint8Array): Record<string, { count: number; offset: number }> {
  const head = new TextDecoder().decode(data.subarray(0, Math.min(4096, data.byteLength)));
  const start = head.indexOf("MLPDataStart:");
  const end = head.indexOf("MLPDataEnd:");
  if (start < 0) throw new Error("Track.geo: MLPDataStart missing");
  const fields: Record<string, { count: number; offset: number }> = {};
  for (const line of head.substring(start, end > 0 ? end : 4096).split("\n")) {
    const match = line.trim().match(/^(\w+):(\w+):(\d+):(\d+):\s+(\d+)$/);
    if (match) fields[match[1]!] = { count: Number(match[3]), offset: Number(match[5]) };
  }
  return fields;
}

function readTrackGeo(root: string, layout: FmLayout, mirrorX: boolean): TrackGeo {
  const dedupePath = fmDedupePath(root);
  const dedupe = existsSync(dedupePath) ? FmDedupe.open(dedupePath) : undefined;
  const archive = FmArchive.open(layout.ribbonZip, dedupe ? { dedupe } : undefined);
  try {
    const names = [...archive.entries().keys()];
    const name = names.find(entry => /AI[\\/]Track\.geo$/i.test(entry)) ?? names.find(entry => /track\.geo$/i.test(entry));
    if (!name) throw new Error("AI/Track.geo missing from ribbon zip");
    const data = archive.read(name);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const fields = readGeoFields(data);
    const fx = fields.fWaypointX;
    const fy = fields.fWaypointY;
    const fz = fields.fWaypointZ;
    if (!fx || !fy || !fz) throw new Error("Track.geo waypoint fields missing");
    const count = fx.count;
    if (fy.count < count || fz.count < count) throw new Error("Track.geo waypoint counts differ");
    const x = new Float64Array(count);
    const z = new Float64Array(count);
    const altitude = new Float64Array(count);
    const sx = mirrorX ? -1 : 1;
    const sz = mirrorX ? 1 : -1;
    for (let i = 0; i < count; i++) {
      x[i] = sx * view.getFloat32(fx.offset + i * 4, true);
      z[i] = sz * view.getFloat32(fy.offset + i * 4, true);
      altitude[i] = view.getFloat32(fz.offset + i * 4, true);
    }
    return { count, x, z, altitude };
  } finally {
    archive.close();
    dedupe?.close();
  }
}

function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
}

function edt1d(source: Float64Array, count: number, target: Float64Array, locations: Int32Array, boundaries: Float64Array): void {
  let k = 0;
  locations[0] = 0;
  boundaries[0] = -Infinity;
  boundaries[1] = Infinity;
  for (let q = 1; q < count; q++) {
    let s = 0;
    while (true) {
      const p = locations[k]!;
      s = ((source[q]! + q * q) - (source[p]! + p * p)) / (2 * (q - p));
      if (s <= boundaries[k]!) k--;
      else break;
    }
    k++;
    locations[k] = q;
    boundaries[k] = s;
    boundaries[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < count; q++) {
    while (boundaries[k + 1]! < q) k++;
    const p = locations[k]!;
    target[q] = (q - p) * (q - p) + source[p]!;
  }
}

interface CoverageGrid {
  originX: number;
  originZ: number;
  cellSize: number;
  width: number;
  height: number;
  target: Uint8Array;
  covered: Uint8Array;
  groundCovered: Uint8Array;
  terrainCovered: Uint8Array;
  distanceM: Float32Array;
  targetCount: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function trackExtent(track: TrackGeo): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < track.count; i++) {
    const x = track.x[i]!;
    const z = track.z[i]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function seedTrackCells(track: TrackGeo, originX: number, originZ: number, cellSize: number, width: number, height: number): Uint8Array {
  const seeds = new Uint8Array(width * height);
  for (let i = 0; i < track.count; i++) {
    const j = (i + 1) % track.count;
    const x0 = track.x[i]!;
    const z0 = track.z[i]!;
    const dx = track.x[j]! - x0;
    const dz = track.z[j]! - z0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (cellSize * 0.5)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = Math.floor((x0 + dx * t - originX) / cellSize);
      const cz = Math.floor((z0 + dz * t - originZ) / cellSize);
      if (cx >= 0 && cx < width && cz >= 0 && cz < height) seeds[cz * width + cx] = 1;
    }
  }
  return seeds;
}

function squaredDistanceField(seeds: Uint8Array, width: number, height: number): Float64Array {
  const infinity = 1e15;
  const lineSize = Math.max(width, height);
  const source = new Float64Array(lineSize);
  const target = new Float64Array(lineSize);
  const locations = new Int32Array(lineSize);
  const boundaries = new Float64Array(lineSize + 1);
  const distances = new Float64Array(width * height);
  for (let z = 0; z < height; z++) {
    for (let x = 0; x < width; x++) source[x] = seeds[z * width + x] ? 0 : infinity;
    edt1d(source, width, target, locations, boundaries);
    for (let x = 0; x < width; x++) distances[z * width + x] = target[x]!;
  }
  for (let x = 0; x < width; x++) {
    for (let z = 0; z < height; z++) source[z] = distances[z * width + x]!;
    edt1d(source, height, target, locations, boundaries);
    for (let z = 0; z < height; z++) distances[z * width + x] = target[z]!;
  }
  return distances;
}

function buildCoverageGrid(track: TrackGeo): CoverageGrid {
  const cellSize = 4;
  const radius = 150;
  const { minX, maxX, minZ, maxZ } = trackExtent(track);
  const pad = radius + cellSize * 4;
  const originX = Math.floor((minX - pad) / cellSize) * cellSize;
  const originZ = Math.floor((minZ - pad) / cellSize) * cellSize;
  const width = Math.ceil((maxX + pad - originX) / cellSize) + 1;
  const height = Math.ceil((maxZ + pad - originZ) / cellSize) + 1;
  const distances = squaredDistanceField(seedTrackCells(track, originX, originZ, cellSize, width, height), width, height);
  const threshold = (radius / cellSize) ** 2;
  const targetMask = new Uint8Array(width * height);
  const distanceM = new Float32Array(width * height);
  let targetCount = 0;
  for (let i = 0; i < targetMask.length; i++) {
    distanceM[i] = Math.sqrt(distances[i]!) * cellSize;
    if (distances[i]! <= threshold) {
      targetMask[i] = 1;
      targetCount++;
    }
  }
  return {
    originX,
    originZ,
    cellSize,
    width,
    height,
    target: targetMask,
    covered: new Uint8Array(width * height),
    groundCovered: new Uint8Array(width * height),
    terrainCovered: new Uint8Array(width * height),
    distanceM,
    targetCount,
    minX: originX,
    maxX: originX + width * cellSize,
    minZ: originZ,
    maxZ: originZ + height * cellSize,
  };
}

interface ClosestPoint {
  d2: number;
  y: number;
}

function closestOnTriangleXZ(
  qx: number,
  qz: number,
  x0: number,
  z0: number,
  y0: number,
  x1: number,
  z1: number,
  y1: number,
  x2: number,
  z2: number,
  y2: number,
): ClosestPoint {
  const denominator = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2);
  if (Math.abs(denominator) > 1e-12) {
    const a = ((z1 - z2) * (qx - x2) + (x2 - x1) * (qz - z2)) / denominator;
    const b = ((z2 - z0) * (qx - x2) + (x0 - x2) * (qz - z2)) / denominator;
    const c = 1 - a - b;
    if (a >= 0 && b >= 0 && c >= 0) return { d2: 0, y: a * y0 + b * y1 + c * y2 };
  }
  let bestD2 = Infinity;
  let bestY = 0;
  const edge = (ax: number, az: number, ay: number, bx: number, bz: number, by: number) => {
    const dx = bx - ax;
    const dz = bz - az;
    const length2 = dx * dx + dz * dz;
    let t = length2 > 0 ? ((qx - ax) * dx + (qz - az) * dz) / length2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = ax + t * dx;
    const cz = az + t * dz;
    const d2 = (qx - cx) * (qx - cx) + (qz - cz) * (qz - cz);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestY = ay + t * (by - ay);
    }
  };
  edge(x0, z0, y0, x1, z1, y1);
  edge(x1, z1, y1, x2, z2, y2);
  edge(x2, z2, y2, x0, z0, y0);
  return { d2: bestD2, y: bestY };
}

interface TriangleIndex {
  minX: number;
  minZ: number;
  cellSize: number;
  gridW: number;
  gridH: number;
  cells: (number[] | undefined)[];
}

function indexRoadTriangles(roadTris: number[], track: TrackGeo): TriangleIndex {
  const triCount = roadTris.length / 9;
  const extent = trackExtent(track);
  const cellSize = 64;
  const minX = extent.minX - 256;
  const minZ = extent.minZ - 256;
  const gridW = Math.ceil((extent.maxX + 256 - minX) / cellSize) + 1;
  const gridH = Math.ceil((extent.maxZ + 256 - minZ) / cellSize) + 1;
  const cells: (number[] | undefined)[] = new Array(gridW * gridH);
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const x0 = roadTris[o]!;
    const z0 = roadTris[o + 2]!;
    const x1 = roadTris[o + 3]!;
    const z1 = roadTris[o + 5]!;
    const x2 = roadTris[o + 6]!;
    const z2 = roadTris[o + 8]!;
    const cx0 = Math.max(0, Math.floor((Math.min(x0, x1, x2) - minX) / cellSize));
    const cx1 = Math.min(gridW - 1, Math.floor((Math.max(x0, x1, x2) - minX) / cellSize));
    const cz0 = Math.max(0, Math.floor((Math.min(z0, z1, z2) - minZ) / cellSize));
    const cz1 = Math.min(gridH - 1, Math.floor((Math.max(z0, z1, z2) - minZ) / cellSize));
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const index = cz * gridW + cx;
        const list = cells[index] ?? (cells[index] = []);
        list.push(t);
      }
    }
  }
  return { minX, minZ, cellSize, gridW, gridH, cells };
}

interface RoadSearch {
  roadTris: number[];
  index: TriangleIndex;
  visited: Uint32Array;
  stamp: number;
}

function searchRingCell(search: RoadSearch, cellIndex: number, wx: number, wz: number, altitude: number, best: RoadBest): void {
  const list = search.index.cells[cellIndex];
  if (!list) return;
  const { roadTris, visited } = search;
  for (const t of list) {
    if (visited[t] === search.stamp) continue;
    visited[t] = search.stamp;
    const o = t * 9;
    const closest = closestOnTriangleXZ(
      wx,
      wz,
      roadTris[o]!,
      roadTris[o + 2]!,
      roadTris[o + 1]!,
      roadTris[o + 3]!,
      roadTris[o + 5]!,
      roadTris[o + 4]!,
      roadTris[o + 6]!,
      roadTris[o + 8]!,
      roadTris[o + 7]!,
    );
    if (closest.d2 < best.d2 - 1e-9 || (Math.abs(closest.d2 - best.d2) <= 1e-9 && Math.abs(closest.y - altitude) < Math.abs(best.y - altitude))) {
      best.d2 = closest.d2;
      best.y = closest.y;
      best.found = true;
    }
  }
}

type RoadBest = { d2: number; y: number; found: boolean };

function searchRing(search: RoadSearch, wcx: number, wcz: number, radius: number, wx: number, wz: number, altitude: number, best: RoadBest): void {
  const { gridW, gridH } = search.index;
  const x0 = Math.max(0, wcx - radius);
  const x1 = Math.min(gridW - 1, wcx + radius);
  const z0 = Math.max(0, wcz - radius);
  const z1 = Math.min(gridH - 1, wcz + radius);
  for (let cz = z0; cz <= z1; cz++) {
    const fullRow = radius === 0 || cz === z0 || cz === z1;
    const step = fullRow ? 1 : Math.max(1, x1 - x0);
    for (let cx = x0; cx <= x1; cx += step) searchRingCell(search, cz * gridW + cx, wx, wz, altitude, best);
  }
}

function nearestRoadPoint(search: RoadSearch, wx: number, wz: number, altitude: number): { d2: number; y: number } | undefined {
  const { minX, minZ, cellSize, gridW, gridH } = search.index;
  const wcx = Math.floor((wx - minX) / cellSize);
  const wcz = Math.floor((wz - minZ) / cellSize);
  const best: RoadBest = { d2: Infinity, y: 0, found: false };
  const maxRadius = Math.max(gridW, gridH);
  search.stamp++;
  for (let radius = 0; radius <= maxRadius; radius++) {
    if (best.found && radius >= 1 && Math.sqrt(best.d2) <= (radius - 1) * cellSize) break;
    searchRing(search, wcx, wcz, radius, wx, wz, altitude, best);
  }
  return best.found ? best : undefined;
}

function computeRoadGap(roadTris: number[], track: TrackGeo): RoadGapMetrics {
  const triCount = roadTris.length / 9;
  const result: RoadGapMetrics = {
    waypoints: track.count,
    matchedWaypoints: 0,
    roadTriangles: triCount,
    medianAbsGapM: null,
    medianSignedGapM: null,
    medianHorizontalM: null,
    p90AbsGapM: null,
    p95AbsGapM: null,
    maxAbsGapM: null,
  };
  if (triCount === 0) return result;
  const search: RoadSearch = { roadTris, index: indexRoadTriangles(roadTris, track), visited: new Uint32Array(triCount), stamp: 0 };
  const gaps: number[] = [];
  const signedGaps: number[] = [];
  const horizontal: number[] = [];
  for (let i = 0; i < track.count; i++) {
    const altitude = track.altitude[i]!;
    const nearest = nearestRoadPoint(search, track.x[i]!, track.z[i]!, altitude);
    if (!nearest) continue;
    result.matchedWaypoints++;
    const signed = nearest.y - altitude;
    signedGaps.push(signed);
    gaps.push(Math.abs(signed));
    horizontal.push(Math.sqrt(nearest.d2));
  }
  gaps.sort((a, b) => a - b);
  signedGaps.sort((a, b) => a - b);
  horizontal.sort((a, b) => a - b);
  result.medianAbsGapM = quantile(gaps, 0.5);
  result.medianSignedGapM = quantile(signedGaps, 0.5);
  result.medianHorizontalM = quantile(horizontal, 0.5);
  result.p90AbsGapM = quantile(gaps, 0.9);
  result.p95AbsGapM = quantile(gaps, 0.95);
  result.maxAbsGapM = gaps.length ? gaps[gaps.length - 1]! : null;
  return result;
}

function pointInTriangle2D(px: number, pz: number, x0: number, z0: number, x1: number, z1: number, x2: number, z2: number): boolean {
  const area = (x1 - x0) * (z2 - z0) - (x2 - x0) * (z1 - z0);
  if (Math.abs(area) < 1e-9) return false;
  const d1 = (px - x1) * (z2 - z1) - (pz - z1) * (x2 - x1);
  const d2 = (px - x2) * (z0 - z2) - (pz - z2) * (x0 - x2);
  const d3 = (px - x0) * (z1 - z0) - (pz - z0) * (x1 - x0);
  const hasNegative = d1 < -1e-7 || d2 < -1e-7 || d3 < -1e-7;
  const hasPositive = d1 > 1e-7 || d2 > 1e-7 || d3 > 1e-7;
  return !(hasNegative && hasPositive);
}

function boxOverlapsGrid(grid: CoverageGrid, minX: number, maxX: number, minZ: number, maxZ: number): boolean {
  return !(maxX < grid.minX || minX > grid.maxX || maxZ < grid.minZ || minZ > grid.maxZ);
}

function cellRange(min: number, max: number, origin: number, cellSize: number, count: number): [number, number] {
  return [Math.max(0, Math.floor((min - origin) / cellSize)), Math.min(count - 1, Math.floor((max - origin) / cellSize))];
}

function rasterizeTriangle(
  grid: CoverageGrid,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  terrain: boolean,
  ground: boolean,
): void {
  const minX = Math.min(x0, x1, x2);
  const maxX = Math.max(x0, x1, x2);
  const minZ = Math.min(z0, z1, z2);
  const maxZ = Math.max(z0, z1, z2);
  if (!boxOverlapsGrid(grid, minX, maxX, minZ, maxZ)) return;
  const [cx0, cx1] = cellRange(minX, maxX, grid.originX, grid.cellSize, grid.width);
  const [cz0, cz1] = cellRange(minZ, maxZ, grid.originZ, grid.cellSize, grid.height);
  for (let cz = cz0; cz <= cz1; cz++) {
    const pz = grid.originZ + (cz + 0.5) * grid.cellSize;
    for (let cx = cx0; cx <= cx1; cx++) {
      const index = cz * grid.width + cx;
      if (!grid.target[index] || grid.covered[index]) continue;
      const px = grid.originX + (cx + 0.5) * grid.cellSize;
      if (!pointInTriangle2D(px, pz, x0, z0, x1, z1, x2, z2)) continue;
      grid.covered[index] = 1;
      grid.groundCovered[index] |= Number(ground);
      grid.terrainCovered[index] |= Number(terrain);
    }
  }
}

const groundKinds: Record<string, true> = { terrain: true, road: true, racing: true, kerb: true, water: true };
const roadKinds: Record<string, true> = { road: true, racing: true };

const BYTES_PER_MB = 1048576;

function toMB(bytes: number): number {
  return Math.round(bytes / BYTES_PER_MB);
}

function pct(part: number, whole: number): number {
  return whole ? Math.round((part / whole) * 1000) / 10 : 0;
}

function recordError(audit: LayoutAudit, message: string): void {
  audit.error = audit.error ?? message;
}

class RssTracker {
  readonly start = process.memoryUsage().rss;
  peak = this.start;

  sample(): number {
    const rss = process.memoryUsage().rss;
    this.peak = Math.max(this.peak, rss);
    return rss;
  }

  finish(audit: LayoutAudit): void {
    this.sample();
    audit.rssPeakMB = toMB(this.peak);
    audit.rssGrowthMB = toMB(this.peak - this.start);
  }
}

function newLayoutAudit(layout: FmLayout, mirrorX: boolean, rssStart: number): LayoutAudit {
  return {
    ordinal: layout.ordinal,
    venue: layout.venue,
    ribbon: layout.ribbon,
    mirrorX,
    status: 0,
    coldVenueMs: 0,
    rssStartMB: toMB(rssStart),
    rssPeakMB: 0,
    rssGrowthMB: 0,
    rssAfterVenueMB: 0,
    rssAfterCellsMB: 0,
    rssAfterMeshesMB: 0,
    instances: 0,
    placements: 0,
    meshCount: 0,
    triangles: 0,
    unresolved: 0,
    manifestFailedModels: 0,
    manifestFailedInstances: 0,
    cellFailures: 0,
    meshFailures: 0,
    decodeFailures: 0,
    meshResources: 0,
    meshP50Ms: null,
    meshP95Ms: null,
    meshMaxMs: null,
    roadGap: null,
    coverage: null,
    bytesFetched: 0,
    cells: 0,
  };
}

interface VenueDirectory {
  cellSize: number;
  cells: string[];
  cellBounds: Record<string, number[]>;
  meshCount: number;
  placements: number;
  roadBounds: number[];
  resourceBase: string;
}

function isValidManifest(directory: VenueDirectory): boolean {
  return Array.isArray(directory.cells)
    && directory.cells.includes("base")
    && directory.cells.every(id => id === "base" || (Array.isArray(directory.cellBounds[id]) && directory.cellBounds[id]!.every(Number.isFinite)))
    && Number.isFinite(directory.cellSize)
    && directory.cellSize > 0
    && directory.meshCount > 0
    && Array.isArray(directory.roadBounds)
    && directory.roadBounds.length === 6
    && directory.roadBounds.every(Number.isFinite);
}

function recordVenueStats(audit: LayoutAudit, stats: FmVenueStats): void {
  audit.instances = stats.instances;
  audit.placements = stats.placements;
  audit.meshCount = stats.meshCount;
  audit.triangles = stats.triangles;
  audit.unresolved = stats.unresolved;
  audit.stats = stats;
  audit.manifestFailedModels = stats.failedModels;
  audit.manifestFailedInstances = stats.failedModelInstances;
}

function parseCellBatches(
  audit: LayoutAudit,
  cellId: string,
  buffer: ArrayBuffer,
  meshCount: number,
  placementsByMesh: Map<number, Float32Array[]>,
): void {
  const view = new DataView(buffer);
  let cursor = 0;
  while (cursor < buffer.byteLength) {
    if (cursor + 8 > buffer.byteLength) {
      audit.cellFailures++;
      recordError(audit, `cell ${cellId}: truncated batch`);
      return;
    }
    const meshId = view.getUint32(cursor, true);
    const count = view.getUint32(cursor + 4, true);
    cursor += 8;
    if (meshId >= meshCount || count === 0 || cursor + count * 64 > buffer.byteLength) {
      audit.cellFailures++;
      recordError(audit, `cell ${cellId}: invalid batch`);
      return;
    }
    const matrices = new Float32Array(buffer, cursor, count * 16);
    cursor += count * 64;
    const list = placementsByMesh.get(meshId);
    if (list) list.push(matrices);
    else placementsByMesh.set(meshId, [matrices]);
  }
}

async function fetchCells(audit: LayoutAudit, directory: VenueDirectory, rss: RssTracker): Promise<Map<number, Float32Array[]>> {
  const placementsByMesh = new Map<number, Float32Array[]>();
  for (const cellId of directory.cells) {
    const cellResponse = await fmSceneRoutes.request(`${directory.resourceBase}/cell/${cellId}`);
    if (cellResponse.status !== 200) {
      audit.cellFailures++;
      recordError(audit, `cell ${cellId}: ${cellResponse.status}`);
      continue;
    }
    const buffer = await cellResponse.arrayBuffer();
    audit.bytesFetched += buffer.byteLength;
    if (buffer.byteLength % 8 !== 0) {
      audit.cellFailures++;
      recordError(audit, `cell ${cellId}: truncated`);
      continue;
    }
    parseCellBatches(audit, cellId, buffer, directory.meshCount, placementsByMesh);
    rss.sample();
  }
  return placementsByMesh;
}

interface MeshGeometry {
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
  groups: { start: number; count: number }[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
}

function positionBounds(positions: Float32Array): MeshGeometry["bounds"] {
  const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < bounds.minX) bounds.minX = x;
    if (x > bounds.maxX) bounds.maxX = x;
    if (y < bounds.minY) bounds.minY = y;
    if (y > bounds.maxY) bounds.maxY = y;
    if (z < bounds.minZ) bounds.minZ = z;
    if (z > bounds.maxZ) bounds.maxZ = z;
  }
  return bounds;
}

function parseMeshPacket(buffer: ArrayBuffer): MeshGeometry | string {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8) return "truncated packet";
  const headerLength = view.getUint32(0, true);
  if (4 + headerLength > buffer.byteLength) return "invalid header";
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength))) as {
    positions: [number, number];
    indices: [number, number];
    indexBytes?: number;
    groups?: { material: number; start: number; count: number; kerb?: boolean; tree?: boolean }[];
  };
  const prefix = 4 + Math.ceil(headerLength / 4) * 4;
  const positionsOffset = prefix + header.positions[0];
  const positionCount = header.positions[1];
  const indicesOffset = prefix + header.indices[0];
  const indexCount = header.indices[1];
  const indexSize = header.indexBytes === 2 ? 2 : 4;
  if (positionsOffset < 0 || positionsOffset + positionCount * 4 > buffer.byteLength || indicesOffset < 0 || indicesOffset + indexCount * indexSize > buffer.byteLength) {
    return "invalid spans";
  }
  const positions = new Float32Array(buffer, positionsOffset, positionCount);
  const indices = header.indexBytes === 2 ? new Uint16Array(buffer, indicesOffset, indexCount) : new Uint32Array(buffer, indicesOffset, indexCount);
  return { positions, indices, groups: header.groups ?? [], bounds: positionBounds(positions) };
}

class Scratch {
  x = new Float32Array(0);
  y = new Float32Array(0);
  z = new Float32Array(0);

  ensure(vertexCount: number): void {
    if (this.x.length >= vertexCount) return;
    this.x = new Float32Array(vertexCount);
    this.y = new Float32Array(vertexCount);
    this.z = new Float32Array(vertexCount);
  }
}

interface RasterContext {
  grid: CoverageGrid;
  roadTris: number[];
  scratch: Scratch;
}

function placementOverlapsGrid(bounds: MeshGeometry["bounds"], m: Float32Array, mo: number, grid: CoverageGrid): boolean {
  const worldX: number[] = [];
  const worldZ: number[] = [];
  for (let corner = 0; corner < 8; corner++) {
    const lx = corner & 1 ? bounds.maxX : bounds.minX;
    const ly = corner & 2 ? bounds.maxY : bounds.minY;
    const lz = corner & 4 ? bounds.maxZ : bounds.minZ;
    worldX.push(m[mo]! * lx + m[mo + 4]! * ly + m[mo + 8]! * lz + m[mo + 12]!);
    worldZ.push(m[mo + 2]! * lx + m[mo + 6]! * ly + m[mo + 10]! * lz + m[mo + 14]!);
  }
  return boxOverlapsGrid(grid, Math.min(...worldX), Math.max(...worldX), Math.min(...worldZ), Math.max(...worldZ));
}

function transformVertices(positions: Float32Array, scratch: Scratch, m: Float32Array, mo: number): void {
  const m0 = m[mo]!, m1 = m[mo + 1]!, m2 = m[mo + 2]!;
  const m4 = m[mo + 4]!, m5 = m[mo + 5]!, m6 = m[mo + 6]!;
  const m8 = m[mo + 8]!, m9 = m[mo + 9]!, m10 = m[mo + 10]!;
  const tx = m[mo + 12]!, ty = m[mo + 13]!, tz = m[mo + 14]!;
  for (let i = 0, v = 0; i < positions.length; i += 3, v++) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    scratch.x[v] = m0 * x + m4 * y + m8 * z + tx;
    scratch.y[v] = m1 * x + m5 * y + m9 * z + ty;
    scratch.z[v] = m2 * x + m6 * y + m10 * z + tz;
  }
}

function rasterizePlacement(ctx: RasterContext, geometry: MeshGeometry, isRoad: boolean, isTerrain: boolean, isGround: boolean): void {
  const { grid, roadTris, scratch } = ctx;
  const vertexCount = geometry.positions.length / 3;
  const { indices } = geometry;
  for (const group of geometry.groups) {
    const end = group.start + group.count;
    for (let i = group.start; i + 2 < end; i += 3) {
      const ia = indices[i]!;
      const ib = indices[i + 1]!;
      const ic = indices[i + 2]!;
      if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) continue;
      const ax = scratch.x[ia]!, ay = scratch.y[ia]!, az = scratch.z[ia]!;
      const bx = scratch.x[ib]!, by = scratch.y[ib]!, bz = scratch.z[ib]!;
      const cx = scratch.x[ic]!, cy = scratch.y[ic]!, cz = scratch.z[ic]!;
      if (isRoad && !(Math.max(ax, bx, cx) < grid.minX || Math.min(ax, bx, cx) > grid.maxX || Math.max(az, bz, cz) < grid.minZ || Math.min(az, bz, cz) > grid.maxZ)) {
        roadTris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      }
      rasterizeTriangle(grid, ax, az, bx, bz, cx, cz, isTerrain, isGround);
    }
  }
}

function rasterizeMesh(ctx: RasterContext, geometry: MeshGeometry, placements: readonly Float32Array[], kind: string | undefined): void {
  ctx.scratch.ensure(geometry.positions.length / 3);
  const isRoad = Boolean(kind && roadKinds[kind]);
  const isTerrain = kind === "terrain";
  const isGround = Boolean(kind && groundKinds[kind]);
  for (const matrices of placements) {
    for (let mo = 0; mo < matrices.length; mo += 16) {
      if (!placementOverlapsGrid(geometry.bounds, matrices, mo, ctx.grid)) continue;
      transformVertices(geometry.positions, ctx.scratch, matrices, mo);
      rasterizePlacement(ctx, geometry, isRoad, isTerrain, isGround);
    }
  }
}

async function fetchAndRasterizeMeshes(
  audit: LayoutAudit,
  directory: VenueDirectory,
  placementsByMesh: ReadonlyMap<number, Float32Array[]>,
  meshKinds: readonly string[] | undefined,
  ctx: RasterContext,
  rss: RssTracker,
): Promise<number[]> {
  const latencies: number[] = [];
  const mainGc = typeof Bun === "undefined" ? undefined : Bun.gc;
  for (let meshId = 0; meshId < directory.meshCount; meshId++) {
    const meshStart = performance.now();
    const meshResponse = await fmSceneRoutes.request(`${directory.resourceBase}/mesh/${meshId}`);
    latencies.push(performance.now() - meshStart);
    audit.meshResources++;
    if (meshResponse.status !== 200) {
      audit.meshFailures++;
      recordError(audit, `mesh ${meshId}: ${meshResponse.status}`);
      if (meshId % 128 === 0) rss.sample();
      continue;
    }
    const buffer = await meshResponse.arrayBuffer();
    audit.bytesFetched += buffer.byteLength;
    if ((meshId & 63) === 63) mainGc?.(true);
    const geometry = parseMeshPacket(buffer);
    if (typeof geometry === "string") {
      audit.meshFailures++;
      recordError(audit, `mesh ${meshId}: ${geometry}`);
      continue;
    }
    const placements = placementsByMesh.get(meshId);
    if (placements) rasterizeMesh(ctx, geometry, placements, meshKinds?.[meshId]);
    if (meshId % 128 === 0) rss.sample();
  }
  return latencies;
}

function markVoidCells(grid: CoverageGrid): Uint8Array {
  const excluded = new Uint8Array(grid.width * grid.height);
  const queue: number[] = [];
  const claim = (index: number): boolean => {
    if (!grid.target[index] || grid.covered[index] || excluded[index]) return false;
    excluded[index] = 1;
    queue.push(index);
    return true;
  };
  const targetAt = (cx: number, cz: number): number => cx < 0 || cz < 0 || cx >= grid.width || cz >= grid.height ? 0 : grid.target[cz * grid.width + cx]!;
  const isBorderCell = (cx: number, cz: number): boolean => !(targetAt(cx - 1, cz) && targetAt(cx + 1, cz) && targetAt(cx, cz - 1) && targetAt(cx, cz + 1));
  for (let cz = 0; cz < grid.height; cz++) {
    for (let cx = 0; cx < grid.width; cx++) {
      if (isBorderCell(cx, cz)) claim(cz * grid.width + cx);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head]!;
    const cx = index % grid.width;
    const cz = Math.floor(index / grid.width);
    for (const [nx, nz] of [[cx - 1, cz], [cx + 1, cz], [cx, cz - 1], [cx, cz + 1]] as const) {
      if (nx >= 0 && nz >= 0 && nx < grid.width && nz < grid.height) claim(nz * grid.width + nx);
    }
  }
  return excluded;
}

const COVERAGE_BANDS = [50, 75, 100, 125, 150];

class CoverageAccumulator {
  coveredCells = 0;
  groundCells = 0;
  terrainOnlyCells = 0;
  excludedVoidCells = 0;
  missingGeometryCells = 0;
  outsideFogTarget = 0;
  outsideFogCovered = 0;
  private missingMinX = Infinity;
  private missingMaxX = -Infinity;
  private missingMinZ = Infinity;
  private missingMaxZ = -Infinity;
  private missingMinDist = Infinity;
  private missingMaxDist = -Infinity;
  private readonly bandTarget = COVERAGE_BANDS.map(() => 0);
  private readonly bandCovered = COVERAGE_BANDS.map(() => 0);
  private readonly fogTarget: number[];
  private readonly fogCovered: number[];
  private readonly fogGround: number[];
  private readonly fogTerrain: number[];

  constructor(private readonly grid: CoverageGrid, private readonly fogBounds: readonly number[][], private readonly excluded: Uint8Array) {
    this.fogTarget = fogBounds.map(() => 0);
    this.fogCovered = fogBounds.map(() => 0);
    this.fogGround = fogBounds.map(() => 0);
    this.fogTerrain = fogBounds.map(() => 0);
  }

  addAll(): void {
    const { grid } = this;
    for (let cz = 0; cz < grid.height; cz++) {
      for (let cx = 0; cx < grid.width; cx++) {
        const i = cz * grid.width + cx;
        if (grid.target[i]) this.addCell(i, grid.originX + (cx + 0.5) * grid.cellSize, grid.originZ + (cz + 0.5) * grid.cellSize);
      }
    }
  }

  private addCell(i: number, px: number, pz: number): void {
    const { grid } = this;
    const covered = Boolean(grid.covered[i]);
    const distance = grid.distanceM[i]!;
    for (let b = 0; b < COVERAGE_BANDS.length; b++) {
      if (distance > COVERAGE_BANDS[b]!) continue;
      this.bandTarget[b]!++;
      if (covered) this.bandCovered[b]!++;
    }
    if (covered) this.coveredCells++;
    else this.addMissing(i, px, pz, distance);
    if (grid.groundCovered[i]) this.groundCells++;
    if (grid.terrainCovered[i]) this.terrainOnlyCells++;
    this.addFog(i, px, pz, covered);
  }

  private addMissing(i: number, px: number, pz: number, distance: number): void {
    if (this.excluded[i]) this.excludedVoidCells++;
    else this.missingGeometryCells++;
    this.missingMinX = Math.min(this.missingMinX, px);
    this.missingMaxX = Math.max(this.missingMaxX, px);
    this.missingMinZ = Math.min(this.missingMinZ, pz);
    this.missingMaxZ = Math.max(this.missingMaxZ, pz);
    this.missingMinDist = Math.min(this.missingMinDist, distance);
    this.missingMaxDist = Math.max(this.missingMaxDist, distance);
  }

  private addFog(i: number, px: number, pz: number, covered: boolean): void {
    const fogIndex = this.fogBounds.findIndex(bounds => px >= bounds[0]! && px <= bounds[3]! && pz >= bounds[2]! && pz <= bounds[5]!);
    if (fogIndex < 0) {
      this.outsideFogTarget++;
      if (covered) this.outsideFogCovered++;
      return;
    }
    this.fogTarget[fogIndex]!++;
    if (covered) this.fogCovered[fogIndex]!++;
    if (this.grid.groundCovered[i]) this.fogGround[fogIndex]!++;
    if (this.grid.terrainCovered[i]) this.fogTerrain[fogIndex]!++;
  }

  toMetrics(): CoverageMetrics {
    const { grid, excludedVoidCells, coveredCells } = this;
    const inWorld = grid.targetCount - excludedVoidCells;
    return {
      cellSizeM: grid.cellSize,
      targetCells: grid.targetCount,
      coveredCells,
      terrainOnlyCells: this.terrainOnlyCells,
      coveragePct: inWorld > 0 ? pct(coveredCells, inWorld) : 0,
      groundCoveragePct: pct(this.groundCells, grid.targetCount),
      terrainOnlyPct: pct(this.terrainOnlyCells, grid.targetCount),
      fogVolumes: this.fogBounds.map((bounds, index) => ({
        bounds: bounds.map(value => Math.round(value)),
        targetCells: this.fogTarget[index]!,
        coveredCells: this.fogCovered[index]!,
        coveragePct: pct(this.fogCovered[index]!, this.fogTarget[index]!),
        groundCells: this.fogGround[index]!,
        terrainCells: this.fogTerrain[index]!,
      })),
      outsideFogTargetCells: this.outsideFogTarget,
      outsideFogCoveredCells: this.outsideFogCovered,
      outsideFogCoveragePct: pct(this.outsideFogCovered, this.outsideFogTarget),
      missingBbox: Number.isFinite(this.missingMinX) ? [this.missingMinX, this.missingMaxX, this.missingMinZ, this.missingMaxZ] : null,
      missingMinDistM: Number.isFinite(this.missingMinDist) ? Math.round(this.missingMinDist * 10) / 10 : null,
      missingMaxDistM: Number.isFinite(this.missingMaxDist) ? Math.round(this.missingMaxDist * 10) / 10 : null,
      coveragePctByRadius: Object.fromEntries(COVERAGE_BANDS.map((radius, b) => [`${radius}m`, pct(this.bandCovered[b]!, this.bandTarget[b]!)])),
      rawCoveragePct: pct(coveredCells, grid.targetCount),
      excludedVoidCells,
      inWorldTargetCells: inWorld,
      missingGeometryCells: this.missingGeometryCells,
    };
  }
}

function measureCoverage(grid: CoverageGrid, fogBounds: readonly number[][]): CoverageMetrics {
  const accumulator = new CoverageAccumulator(grid, fogBounds, markVoidCells(grid));
  accumulator.addAll();
  return accumulator.toMetrics();
}

function recordLatencies(audit: LayoutAudit, latencies: number[]): void {
  latencies.sort((a, b) => a - b);
  const rounded = (value: number) => Math.round(value * 10) / 10;
  audit.meshP50Ms = latencies.length ? rounded(quantile(latencies, 0.5)!) : null;
  audit.meshP95Ms = latencies.length ? rounded(quantile(latencies, 0.95)!) : null;
  audit.meshMaxMs = latencies.length ? rounded(latencies[latencies.length - 1]!) : null;
}

async function auditLayout(root: string, layout: FmLayout): Promise<LayoutAudit> {
  const mirrorX = fmMirrorsX(layout.ordinal);
  const rss = new RssTracker();
  const audit = newLayoutAudit(layout, mirrorX, rss.start);
  const start = performance.now();
  const response = await fmSceneRoutes.request(`/api/replay/fm-scene/venue?trackId=${layout.ordinal}`);
  audit.coldVenueMs = Math.round((performance.now() - start) * 10) / 10;
  audit.status = response.status;
  rss.sample();
  if (response.status !== 200) {
    audit.error = await response.text();
    rss.finish(audit);
    return audit;
  }
  const directory = await response.json() as VenueDirectory;
  const diagnostics = fmVenueDiagnostics(layout, mirrorX);
  if (diagnostics) recordVenueStats(audit, diagnostics.stats);
  audit.cells = directory.cells.length;
  audit.placements = directory.placements;
  audit.meshCount = directory.meshCount;
  audit.rssAfterVenueMB = toMB(rss.sample());
  if (!isValidManifest(directory)) audit.error = "invalid venue manifest";
  const placementsByMesh = await fetchCells(audit, directory, rss);
  audit.rssAfterCellsMB = toMB(rss.sample());
  const trackGeo = readTrackGeo(root, layout, mirrorX);
  const grid = buildCoverageGrid(trackGeo);
  const ctx: RasterContext = { grid, roadTris: [], scratch: new Scratch() };
  const latencies = await fetchAndRasterizeMeshes(audit, directory, placementsByMesh, diagnostics?.meshKinds, ctx, rss);
  audit.roadGap = computeRoadGap(ctx.roadTris, trackGeo);
  audit.rssAfterMeshesMB = toMB(process.memoryUsage().rss);
  audit.coverage = measureCoverage(grid, diagnostics?.fogBounds ?? []);
  recordLatencies(audit, latencies);
  audit.decodeFailures = audit.manifestFailedModels + audit.meshFailures;
  rss.finish(audit);
  return audit;
}

function formatGap(value: number | null | undefined): string {
  return value === null || value === undefined ? "-" : value.toFixed(3);
}

function logLayoutRow(result: LayoutAudit): void {
  const gap = result.roadGap;
  const coverage = result.coverage;
  console.log([
    String(result.ordinal).padStart(4),
    result.venue.padEnd(18),
    String(result.status).padStart(3),
    `cold=${result.coldVenueMs.toFixed(0)}ms`,
    `inst=${result.instances}`,
    `tris=${result.triangles}`,
    `unres=${result.unresolved}`,
    `gap=${formatGap(gap?.medianAbsGapM)}`,
    `horiz=${formatGap(gap?.medianHorizontalM)}`,
    `cov=${coverage ? coverage.coveragePct.toFixed(1) : "-"}%`,
    `terr=${coverage ? coverage.terrainOnlyPct.toFixed(1) : "-"}%`,
    `meshP95=${result.meshP95Ms ?? "-"}ms`,
    `fail=${result.decodeFailures + result.cellFailures}`,
    result.error ? `ERR=${result.error.slice(0, 80)}` : "",
  ].join(" "));
}

function layoutSelected(layout: FmLayout): boolean {
  return trackFilters.length === 0 || trackFilters.some(filter => String(layout.ordinal) === filter || layout.venue.toLowerCase().includes(filter));
}

async function auditLayouts(root: string, layouts: readonly FmLayout[], peak: { bytes: number }): Promise<LayoutAudit[]> {
  const selected = layouts.filter(layoutSelected);
  const limited = selected.slice(0, Number.isFinite(limit) ? limit : selected.length);
  const results: LayoutAudit[] = [];
  for (const layout of limited) {
    let result: LayoutAudit;
    try {
      result = await auditLayout(root, layout);
    } catch (error) {
      result = newLayoutAudit(layout, fmMirrorsX(layout.ordinal), process.memoryUsage().rss);
      result.error = error instanceof Error ? error.message : String(error);
    }
    results.push(result);
    peak.bytes = Math.max(peak.bytes, result.rssPeakMB * BYTES_PER_MB);
    logLayoutRow(result);
  }
  return results;
}

async function auditCar(ordinal: number, expectedWheelbase: number | undefined): Promise<CarAudit> {
  const start = performance.now();
  let status = 0;
  let bytes = 0;
  let error: string | undefined;
  let checked: ReturnType<typeof validateCarGlb> | undefined;
  try {
    const response = await fmSceneRoutes.request(`/api/replay/fm-scene/car.glb?carId=${ordinal}`);
    status = response.status;
    if (status === 200) {
      const buffer = await response.arrayBuffer();
      bytes = buffer.byteLength;
      checked = validateCarGlb(buffer, expectedWheelbase);
      error = checked.error;
    } else {
      error = await response.text();
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const { bodyLength, halfWheelbase, wheelbaseMatches, chassisOk } = checked ?? {};
  return {
    ordinal,
    status,
    bytes,
    ms: Math.round((performance.now() - start) * 10) / 10,
    ...(bodyLength !== undefined ? { bodyLength: Math.round(bodyLength * 1000) / 1000 } : {}),
    ...(halfWheelbase !== undefined ? { halfWheelbase: Math.round(halfWheelbase * 10000) / 10000 } : {}),
    ...(expectedWheelbase !== undefined ? { expectedWheelbase } : {}),
    ...(wheelbaseMatches !== undefined ? { wheelbaseMatches } : {}),
    ...(chassisOk !== undefined ? { installedChassisOk: chassisOk } : {}),
    ...(error ? { error } : {}),
  };
}

async function auditCars(root: string, peak: { bytes: number }): Promise<CarAudit[]> {
  const carIndex = fmCarIndex(root);
  const dimensions = carDimensionsByOrdinal();
  let carIds = [...carIndex.keys()].sort((a, b) => a - b);
  if (carFilter) carIds = carIds.filter(id => String(id) === carFilter);
  if (Number.isFinite(limit) && carsOnly) carIds = carIds.slice(0, limit);
  const results: CarAudit[] = [];
  for (const ordinal of carIds) {
    const car = await auditCar(ordinal, dimensions.get(ordinal));
    results.push(car);
    if (results.length % 50 === 0) {
      const rss = process.memoryUsage().rss;
      peak.bytes = Math.max(peak.bytes, rss);
      console.log(`cars ${results.length}/${carIds.length} rss=${toMB(rss)}MB last=${ordinal}:${car.status}`);
    }
  }
  return results;
}

async function main(): Promise<void> {
  const root = findInstallRoot();
  if (!root) {
    console.error("Forza Motorsport installation not found");
    process.exitCode = 1;
    return;
  }
  const tracks = fmTracksDirectory(root)!;
  const layouts = [...fmLayoutIndex(root, tracks).values()].sort((a, b) => a.ordinal - b.ordinal);
  mkdirSync(join(tmpdir(), "fm-impl"), { recursive: true });
  const baselineRss = process.memoryUsage().rss;
  const peak = { bytes: baselineRss };
  const layoutResults = carsOnly ? [] : await auditLayouts(root, layouts, peak);
  const carResults = skipCars ? [] : await auditCars(root, peak);
  const globalPeak = peak.bytes;

  const layoutFailures = layoutResults.filter(item => item.status !== 200);
  const decodeFailureCount = layoutResults.reduce((sum, item) => sum + item.decodeFailures, 0);
  const maxCold = layoutResults.reduce((max, item) => Math.max(max, item.coldVenueMs), 0);
  const maxGrowth = layoutResults.reduce((max, item) => Math.max(max, item.rssGrowthMB), 0);
  const ba2Failures = layoutResults.filter(item => item.status === 200 && (!(Math.abs(item.roadGap?.medianAbsGapM ?? Infinity) <= 0.3) || !((item.roadGap?.medianHorizontalM ?? Infinity) <= 2)));
  const ba3Failures = layoutResults.filter(item => item.status === 200 && (item.coverage?.coveragePct ?? 0) < 95);
  const carFailures = carResults.filter(item => item.status !== 200 || item.error);
  const wheelbaseChecked = carResults.filter(item => item.wheelbaseMatches !== undefined);
  const wheelbaseMatches = wheelbaseChecked.filter(item => item.wheelbaseMatches === true).length;
  const ba5WheelbasePassPct = wheelbaseChecked.length ? Math.round((wheelbaseMatches / wheelbaseChecked.length) * 1000) / 10 : 100;
  const ba5Pass = carResults.length > 0 && carFailures.length === 0 && carResults.every(item => item.installedChassisOk === true) && ba5WheelbasePassPct >= 95;
  const ba1Pass = layoutFailures.length === 0 && decodeFailureCount === 0;
  const ba2Pass = ba2Failures.length === 0 && layoutResults.length > 0;
  const ba3Pass = ba3Failures.length === 0 && layoutResults.length > 0;
  const ba4Pass = maxCold <= 5000 && maxGrowth <= 1024 && layoutResults.every(item => item.status !== 200 || (item.meshP95Ms ?? 0) <= 500);
  const report: AuditReport = {
    generatedAt: new Date().toISOString(),
    root,
    layouts: layoutResults,
    cars: carResults,
    summary: {
      installedLayouts: layouts.length,
      auditedLayouts: layoutResults.length,
      successfulLayouts: layoutResults.length - layoutFailures.length,
      failingLayouts: layoutFailures.map(item => ({ ordinal: item.ordinal, venue: item.venue, status: item.status, error: item.error })),
      decodeFailureCount,
      ba1Pass,
      ba2Pass,
      ba2Failures: ba2Failures.map(item => item.ordinal),
      ba3Pass,
      ba3Failures: ba3Failures.map(item => ({ ordinal: item.ordinal, coveragePct: item.coverage?.coveragePct ?? null })),
      ba4Pass,
      maxColdVenueMs: maxCold,
      maxVenueRssGrowthMB: maxGrowth,
      peakRssMB: Math.round(globalPeak / 1048576),
      baselineRssMB: Math.round(baselineRss / 1048576),
      auditedCars: carResults.length,
      successfulCars: carResults.length - carFailures.length,
      failingCars: carFailures.map(item => ({ ordinal: item.ordinal, status: item.status, error: item.error })),
      ba5Pass,
      ba5WheelbaseMatches: wheelbaseMatches,
      ba5WheelbaseChecked: wheelbaseChecked.length,
      ba5WheelbasePassPct,
      cache: { maxScenes: 2 },
    },
  };
  mkdirSync(join(outPath, ".."), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log("\nSummary");
  console.log(JSON.stringify(report.summary, null, 2));
  console.log(`audit: ${outPath}`);
}

await main();

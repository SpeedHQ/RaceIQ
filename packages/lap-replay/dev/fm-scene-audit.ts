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
  const required = ["halfWheelbase", "halfFrontTrack", "halfRearTrack", "bodyLength"];
  if (!chassis) return { error: "missing installedChassis", chassisOk: false };
  for (const field of required) {
    const value = chassis[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return { error: `invalid installedChassis.${field}`, chassisOk: false };
    }
  }
  let minX = Infinity;
  let maxX = -Infinity;
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const accessorIndex = primitive.attributes?.POSITION;
      if (accessorIndex === undefined) continue;
      const accessor = gltf.accessors?.[accessorIndex];
      if (!accessor?.min || !accessor.max) continue;
      if (accessor.min[0]! < minX) minX = accessor.min[0]!;
      if (accessor.max[0]! > maxX) maxX = accessor.max[0]!;
    }
  }
  const bodyLength = Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : undefined;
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
    const head = new TextDecoder().decode(data.subarray(0, Math.min(4096, data.byteLength)));
    const start = head.indexOf("MLPDataStart:");
    const end = head.indexOf("MLPDataEnd:");
    if (start < 0) throw new Error("Track.geo: MLPDataStart missing");
    const fields: Record<string, { count: number; offset: number }> = {};
    for (const line of head.substring(start, end > 0 ? end : 4096).split("\n")) {
      const match = line.trim().match(/^(\w+):(\w+):(\d+):(\d+):\s+(\d+)$/);
      if (match) fields[match[1]!] = { count: Number(match[3]), offset: Number(match[5]) };
    }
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

function buildCoverageGrid(track: TrackGeo): CoverageGrid {
  const cellSize = 4;
  const radius = 150;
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
  const pad = radius + cellSize * 4;
  const originX = Math.floor((minX - pad) / cellSize) * cellSize;
  const originZ = Math.floor((minZ - pad) / cellSize) * cellSize;
  const width = Math.ceil((maxX + pad - originX) / cellSize) + 1;
  const height = Math.ceil((maxZ + pad - originZ) / cellSize) + 1;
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
  const cellSize = 64;
  minX -= 256;
  maxX += 256;
  minZ -= 256;
  maxZ += 256;
  const gridW = Math.ceil((maxX - minX) / cellSize) + 1;
  const gridH = Math.ceil((maxZ - minZ) / cellSize) + 1;
  const cells: number[][] | undefined[] = new Array(gridW * gridH);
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
        let list = cells[index];
        if (!list) cells[index] = list = [];
        list.push(t);
      }
    }
  }
  const visited = new Uint32Array(triCount);
  let stamp = 0;
  const gaps: number[] = [];
  const signedGaps: number[] = [];
  const horizontal: number[] = [];
  for (let i = 0; i < track.count; i++) {
    const wx = track.x[i]!;
    const wz = track.z[i]!;
    const altitude = track.altitude[i]!;
    const wcx = Math.floor((wx - minX) / cellSize);
    const wcz = Math.floor((wz - minZ) / cellSize);
    let bestD2 = Infinity;
    let bestY = 0;
    let found = false;
    const maxRadius = Math.max(gridW, gridH);
    const currentStamp = ++stamp;
    for (let radius = 0; radius <= maxRadius; radius++) {
      if (found && radius >= 1 && Math.sqrt(bestD2) <= (radius - 1) * cellSize) break;
      const x0 = Math.max(0, wcx - radius);
      const x1 = Math.min(gridW - 1, wcx + radius);
      const z0 = Math.max(0, wcz - radius);
      const z1 = Math.min(gridH - 1, wcz + radius);
      for (let cz = z0; cz <= z1; cz++) {
        for (let cx = x0; cx <= x1; cx++) {
          if (radius > 0 && cx !== x0 && cx !== x1 && cz !== z0 && cz !== z1) continue;
          const list = cells[cz * gridW + cx];
          if (!list) continue;
          for (const t of list) {
            if (visited[t] === currentStamp) continue;
            visited[t] = currentStamp;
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
            if (closest.d2 < bestD2 - 1e-9 || (Math.abs(closest.d2 - bestD2) <= 1e-9 && Math.abs(closest.y - altitude) < Math.abs(bestY - altitude))) {
              bestD2 = closest.d2;
              bestY = closest.y;
              found = true;
            }
          }
        }
      }
    }
    if (!found) continue;
    result.matchedWaypoints++;
    const signed = bestY - altitude;
    signedGaps.push(signed);
    gaps.push(Math.abs(signed));
    horizontal.push(Math.sqrt(bestD2));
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
  if (maxX < grid.minX || minX > grid.maxX || maxZ < grid.minZ || minZ > grid.maxZ) return;
  const cx0 = Math.max(0, Math.floor((minX - grid.originX) / grid.cellSize));
  const cx1 = Math.min(grid.width - 1, Math.floor((maxX - grid.originX) / grid.cellSize));
  const cz0 = Math.max(0, Math.floor((minZ - grid.originZ) / grid.cellSize));
  const cz1 = Math.min(grid.height - 1, Math.floor((maxZ - grid.originZ) / grid.cellSize));
  for (let cz = cz0; cz <= cz1; cz++) {
    const pz = grid.originZ + (cz + 0.5) * grid.cellSize;
    for (let cx = cx0; cx <= cx1; cx++) {
      const index = cz * grid.width + cx;
      if (!grid.target[index] || grid.covered[index]) continue;
      const px = grid.originX + (cx + 0.5) * grid.cellSize;
      if (!pointInTriangle2D(px, pz, x0, z0, x1, z1, x2, z2)) continue;
      grid.covered[index] = 1;
      if (ground) grid.groundCovered[index] = 1;
      if (terrain) grid.terrainCovered[index] = 1;
    }
  }
}

const groundKinds: Record<string, true> = { terrain: true, road: true, racing: true, kerb: true, water: true };
const roadKinds: Record<string, true> = { road: true, racing: true };

async function auditLayout(root: string, layout: FmLayout): Promise<LayoutAudit> {
  const mirrorX = fmMirrorsX(layout.ordinal);
  const rssStart = process.memoryUsage().rss;
  let peakRss = rssStart;
  const audit: LayoutAudit = {
    ordinal: layout.ordinal,
    venue: layout.venue,
    ribbon: layout.ribbon,
    mirrorX,
    status: 0,
    coldVenueMs: 0,
    rssStartMB: Math.round(rssStart / 1048576),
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
  const start = performance.now();
  const response = await fmSceneRoutes.request(`/api/replay/fm-scene/venue?trackId=${layout.ordinal}`);
  audit.coldVenueMs = Math.round((performance.now() - start) * 10) / 10;
  audit.status = response.status;
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  if (response.status !== 200) {
    audit.error = await response.text();
    audit.rssPeakMB = Math.round(peakRss / 1048576);
    audit.rssGrowthMB = Math.round((peakRss - rssStart) / 1048576);
    return audit;
  }
  const directory = await response.json() as {
    cellSize: number;
    cells: string[];
    cellBounds: Record<string, number[]>;
    meshCount: number;
    placements: number;
    roadBounds: number[];
    resourceBase: string;
  };
  const diagnostics = fmVenueDiagnostics(layout, mirrorX);
  if (diagnostics) {
    audit.instances = diagnostics.stats.instances;
    audit.placements = diagnostics.stats.placements;
    audit.meshCount = diagnostics.stats.meshCount;
    audit.triangles = diagnostics.stats.triangles;
    audit.unresolved = diagnostics.stats.unresolved;
    audit.stats = diagnostics.stats;
    audit.manifestFailedModels = diagnostics.stats.failedModels;
    audit.manifestFailedInstances = diagnostics.stats.failedModelInstances;
  }
  audit.cells = directory.cells.length;
  audit.placements = directory.placements;
  audit.meshCount = directory.meshCount;
  const fogBounds = diagnostics?.fogBounds ?? [];
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  audit.rssAfterVenueMB = Math.round(process.memoryUsage().rss / 1048576);
  const manifestValid = Array.isArray(directory.cells)
    && directory.cells.includes("base")
    && directory.cells.every(id => id === "base" || (Array.isArray(directory.cellBounds[id]) && directory.cellBounds[id]!.every(Number.isFinite)))
    && Number.isFinite(directory.cellSize)
    && directory.cellSize > 0
    && directory.meshCount > 0
    && Array.isArray(directory.roadBounds)
    && directory.roadBounds.length === 6
    && directory.roadBounds.every(Number.isFinite);
  if (!manifestValid) audit.error = "invalid venue manifest";
  const placementsByMesh = new Map<number, Float32Array[]>();
  for (const cellId of directory.cells) {
    const cellResponse = await fmSceneRoutes.request(`${directory.resourceBase}/cell/${cellId}`);
    if (cellResponse.status !== 200) {
      audit.cellFailures++;
      audit.error = audit.error ?? `cell ${cellId}: ${cellResponse.status}`;
      continue;
    }
    const buffer = await cellResponse.arrayBuffer();
    audit.bytesFetched += buffer.byteLength;
    if (buffer.byteLength % 8 !== 0) {
      audit.cellFailures++;
      audit.error = audit.error ?? `cell ${cellId}: truncated`;
      continue;
    }
    const view = new DataView(buffer);
    let cursor = 0;
    while (cursor < buffer.byteLength) {
      if (cursor + 8 > buffer.byteLength) {
        audit.cellFailures++;
        audit.error = audit.error ?? `cell ${cellId}: truncated batch`;
        break;
      }
      const meshId = view.getUint32(cursor, true);
      const count = view.getUint32(cursor + 4, true);
      cursor += 8;
      if (meshId >= directory.meshCount || count === 0 || cursor + count * 64 > buffer.byteLength) {
        audit.cellFailures++;
        audit.error = audit.error ?? `cell ${cellId}: invalid batch`;
        break;
      }
      const matrices = new Float32Array(buffer, cursor, count * 16);
      cursor += count * 64;
      let list = placementsByMesh.get(meshId);
      if (!list) placementsByMesh.set(meshId, list = []);
      list.push(matrices);
    }
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  audit.rssAfterCellsMB = Math.round(process.memoryUsage().rss / 1048576);
  const trackGeo = readTrackGeo(root, layout, mirrorX);
  const grid = buildCoverageGrid(trackGeo);
  const roadTris: number[] = [];
  const latencies: number[] = [];
  let scratchX = new Float32Array(0);
  let scratchY = new Float32Array(0);
  let scratchZ = new Float32Array(0);
  const mainGc = typeof Bun === "undefined" ? undefined : Bun.gc;
  for (let meshId = 0; meshId < directory.meshCount; meshId++) {
    const kind = diagnostics?.meshKinds[meshId];
    const meshStart = performance.now();
    const meshResponse = await fmSceneRoutes.request(`${directory.resourceBase}/mesh/${meshId}`);
    latencies.push(performance.now() - meshStart);
    audit.meshResources++;
    if (meshResponse.status !== 200) {
      audit.meshFailures++;
      audit.error = audit.error ?? `mesh ${meshId}: ${meshResponse.status}`;
      if (meshId % 128 === 0) peakRss = Math.max(peakRss, process.memoryUsage().rss);
      continue;
    }
    const buffer = await meshResponse.arrayBuffer();
    audit.bytesFetched += buffer.byteLength;
    if ((meshId & 63) === 63) mainGc?.(true);
    const view = new DataView(buffer);
    if (buffer.byteLength < 8) {
      audit.meshFailures++;
      audit.error = audit.error ?? `mesh ${meshId}: truncated packet`;
      continue;
    }
    const headerLength = view.getUint32(0, true);
    if (4 + headerLength > buffer.byteLength) {
      audit.meshFailures++;
      audit.error = audit.error ?? `mesh ${meshId}: invalid header`;
      continue;
    }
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
    if (positionsOffset < 0 || positionsOffset + positionCount * 4 > buffer.byteLength || indicesOffset < 0 || indicesOffset + indexCount * (header.indexBytes === 2 ? 2 : 4) > buffer.byteLength) {
      audit.meshFailures++;
      audit.error = audit.error ?? `mesh ${meshId}: invalid spans`;
      continue;
    }
    const positions = new Float32Array(buffer, positionsOffset, positionCount);
    const indices = header.indexBytes === 2 ? new Uint16Array(buffer, indicesOffset, indexCount) : new Uint32Array(buffer, indicesOffset, indexCount);
    const groups = header.groups ?? [];
    const vertexCount = positionCount / 3;
    if (scratchX.length < vertexCount) {
      scratchX = new Float32Array(vertexCount);
      scratchY = new Float32Array(vertexCount);
      scratchZ = new Float32Array(vertexCount);
    }
    let localMinX = Infinity;
    let localMaxX = -Infinity;
    let localMinY = Infinity;
    let localMaxY = -Infinity;
    let localMinZ = Infinity;
    let localMaxZ = -Infinity;
    for (let i = 0; i < positionCount; i += 3) {
      const x = positions[i]!;
      const y = positions[i + 1]!;
      const z = positions[i + 2]!;
      if (x < localMinX) localMinX = x;
      if (x > localMaxX) localMaxX = x;
      if (y < localMinY) localMinY = y;
      if (y > localMaxY) localMaxY = y;
      if (z < localMinZ) localMinZ = z;
      if (z > localMaxZ) localMaxZ = z;
    }
    const placements = placementsByMesh.get(meshId);
    const isRoad = Boolean(kind && roadKinds[kind]);
    const isTerrain = kind === "terrain";
    const isGround = Boolean(kind && groundKinds[kind]);
    if (placements) {
      for (const matrices of placements) {
        const placementCount = matrices.length / 16;
        for (let p = 0; p < placementCount; p++) {
          const mo = p * 16;
          const m0 = matrices[mo]!;
          const m1 = matrices[mo + 1]!;
          const m2 = matrices[mo + 2]!;
          const m4 = matrices[mo + 4]!;
          const m5 = matrices[mo + 5]!;
          const m6 = matrices[mo + 6]!;
          const m8 = matrices[mo + 8]!;
          const m9 = matrices[mo + 9]!;
          const m10 = matrices[mo + 10]!;
          const tx = matrices[mo + 12]!;
          const ty = matrices[mo + 13]!;
          const tz = matrices[mo + 14]!;
          let worldMinX = Infinity;
          let worldMaxX = -Infinity;
          let worldMinZ = Infinity;
          let worldMaxZ = -Infinity;
          for (let corner = 0; corner < 8; corner++) {
            const lx = corner & 1 ? localMaxX : localMinX;
            const ly = corner & 2 ? localMaxY : localMinY;
            const lz = corner & 4 ? localMaxZ : localMinZ;
            const wx = m0 * lx + m4 * ly + m8 * lz + tx;
            const wz = m2 * lx + m6 * ly + m10 * lz + tz;
            if (wx < worldMinX) worldMinX = wx;
            if (wx > worldMaxX) worldMaxX = wx;
            if (wz < worldMinZ) worldMinZ = wz;
            if (wz > worldMaxZ) worldMaxZ = wz;
          }
          if (worldMaxX < grid.minX || worldMinX > grid.maxX || worldMaxZ < grid.minZ || worldMinZ > grid.maxZ) continue;
          for (let i = 0, v = 0; i < positionCount; i += 3, v++) {
            const x = positions[i]!;
            const y = positions[i + 1]!;
            const z = positions[i + 2]!;
            scratchX[v] = m0 * x + m4 * y + m8 * z + tx;
            scratchY[v] = m1 * x + m5 * y + m9 * z + ty;
            scratchZ[v] = m2 * x + m6 * y + m10 * z + tz;
          }
          for (const group of groups) {
            const end = group.start + group.count;
            for (let i = group.start; i + 2 < end; i += 3) {
              const ia = indices[i]!;
              const ib = indices[i + 1]!;
              const ic = indices[i + 2]!;
              if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) continue;
              const ax = scratchX[ia]!;
              const ay = scratchY[ia]!;
              const az = scratchZ[ia]!;
              const bx = scratchX[ib]!;
              const by = scratchY[ib]!;
              const bz = scratchZ[ib]!;
              const cx = scratchX[ic]!;
              const cy = scratchY[ic]!;
              const cz = scratchZ[ic]!;
              if (isRoad) {
                const maxTx = Math.max(ax, bx, cx);
                const minTx = Math.min(ax, bx, cx);
                const maxTz = Math.max(az, bz, cz);
                const minTz = Math.min(az, bz, cz);
                if (!(maxTx < grid.minX || minTx > grid.maxX || maxTz < grid.minZ || minTz > grid.maxZ)) {
                  roadTris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
                }
              }
              rasterizeTriangle(grid, ax, az, bx, bz, cx, cz, isTerrain, isGround);
            }
          }
        }
      }
    }
    if (meshId % 128 === 0) peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }
  let coveredCells = 0;
  let groundCells = 0;
  let terrainOnlyCells = 0;
  let missingMinX = Infinity;
  let missingMaxX = -Infinity;
  let missingMinZ = Infinity;
  let missingMaxZ = -Infinity;
  let missingMinDist = Infinity;
  let missingMaxDist = -Infinity;
  let excludedVoidCells = 0;
  let missingGeometryCells = 0;
  const excluded = new Uint8Array(grid.width * grid.height);
  const queue: number[] = [];
  const enqueueIfVoid = (cx: number, cz: number) => {
    if (cx < 0 || cz < 0 || cx >= grid.width || cz >= grid.height) return;
    const index = cz * grid.width + cx;
    if (!grid.target[index] || grid.covered[index] || excluded[index]) return;
    const left = cx === 0 ? 0 : grid.target[index - 1]!;
    const right = cx === grid.width - 1 ? 0 : grid.target[index + 1]!;
    const up = cz === 0 ? 0 : grid.target[index - grid.width]!;
    const down = cz === grid.height - 1 ? 0 : grid.target[index + grid.width]!;
    if (left && right && up && down) return;
    excluded[index] = 1;
    queue.push(index);
  };
  for (let cz = 0; cz < grid.height; cz++) {
    for (let cx = 0; cx < grid.width; cx++) enqueueIfVoid(cx, cz);
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head]!;
    const cx = index % grid.width;
    const cz = Math.floor(index / grid.width);
    const neighbors = [
      [cx - 1, cz],
      [cx + 1, cz],
      [cx, cz - 1],
      [cx, cz + 1],
    ];
    for (const [nx, nz] of neighbors) {
      if (nx! < 0 || nz! < 0 || nx! >= grid.width || nz! >= grid.height) continue;
      const ni = nz! * grid.width + nx!;
      if (!grid.target[ni] || grid.covered[ni] || excluded[ni]) continue;
      excluded[ni] = 1;
      queue.push(ni);
    }
  }
  const bands = [50, 75, 100, 125, 150];
  const bandTarget = bands.map(() => 0);
  const bandCovered = bands.map(() => 0);
  const fogTarget = fogBounds.map(() => 0);
  const fogCovered = fogBounds.map(() => 0);
  const fogGround = fogBounds.map(() => 0);
  const fogTerrain = fogBounds.map(() => 0);
  let outsideFogTarget = 0;
  let outsideFogCovered = 0;
  for (let cz = 0; cz < grid.height; cz++) {
    for (let cx = 0; cx < grid.width; cx++) {
      const i = cz * grid.width + cx;
      if (!grid.target[i]) continue;
      const px = grid.originX + (cx + 0.5) * grid.cellSize;
      const pz = grid.originZ + (cz + 0.5) * grid.cellSize;
      const distance = grid.distanceM[i]!;
      for (let b = 0; b < bands.length; b++) {
        if (distance <= bands[b]!) {
          bandTarget[b]!++;
          if (grid.covered[i]) bandCovered[b]!++;
        }
      }
      if (grid.covered[i]) coveredCells++;
      else {
        if (excluded[i]) excludedVoidCells++;
        else missingGeometryCells++;
        if (px < missingMinX) missingMinX = px;
        if (px > missingMaxX) missingMaxX = px;
        if (pz < missingMinZ) missingMinZ = pz;
        if (pz > missingMaxZ) missingMaxZ = pz;
        if (distance < missingMinDist) missingMinDist = distance;
        if (distance > missingMaxDist) missingMaxDist = distance;
      }
      if (grid.groundCovered[i]) groundCells++;
      if (grid.terrainCovered[i]) terrainOnlyCells++;
      let fogIndex = -1;
      for (let f = 0; f < fogBounds.length; f++) {
        const bounds = fogBounds[f]!;
        if (px >= bounds[0] && px <= bounds[3] && pz >= bounds[2] && pz <= bounds[5]) {
          fogIndex = f;
          break;
        }
      }
      if (fogIndex >= 0) {
        fogTarget[fogIndex]!++;
        if (grid.covered[i]) fogCovered[fogIndex]!++;
        if (grid.groundCovered[i]) fogGround[fogIndex]!++;
        if (grid.terrainCovered[i]) fogTerrain[fogIndex]!++;
      } else if (grid.covered[i]) outsideFogCovered++;
      if (fogIndex < 0) outsideFogTarget++;
    }
  }
  audit.roadGap = computeRoadGap(roadTris, trackGeo);
  audit.rssAfterMeshesMB = Math.round(process.memoryUsage().rss / 1048576);
  audit.coverage = {
    cellSizeM: grid.cellSize,
    targetCells: grid.targetCount,
    coveredCells,
    terrainOnlyCells,
    coveragePct: grid.targetCount - excludedVoidCells > 0 ? Math.round((coveredCells / (grid.targetCount - excludedVoidCells)) * 1000) / 10 : 0,
    groundCoveragePct: grid.targetCount ? Math.round((groundCells / grid.targetCount) * 1000) / 10 : 0,
    terrainOnlyPct: grid.targetCount ? Math.round((terrainOnlyCells / grid.targetCount) * 1000) / 10 : 0,
    fogVolumes: fogBounds.map((bounds, index) => ({
      bounds: bounds.map(value => Math.round(value)),
      targetCells: fogTarget[index]!,
      coveredCells: fogCovered[index]!,
      coveragePct: fogTarget[index] ? Math.round((fogCovered[index]! / fogTarget[index]!) * 1000) / 10 : 0,
      groundCells: fogGround[index]!,
      terrainCells: fogTerrain[index]!,
    })),
    outsideFogTargetCells: outsideFogTarget,
    outsideFogCoveredCells: outsideFogCovered,
    outsideFogCoveragePct: outsideFogTarget ? Math.round((outsideFogCovered / outsideFogTarget) * 1000) / 10 : 0,
    missingBbox: Number.isFinite(missingMinX) ? [missingMinX, missingMaxX, missingMinZ, missingMaxZ] : null,
    missingMinDistM: Number.isFinite(missingMinDist) ? Math.round(missingMinDist * 10) / 10 : null,
    missingMaxDistM: Number.isFinite(missingMaxDist) ? Math.round(missingMaxDist * 10) / 10 : null,
    coveragePctByRadius: Object.fromEntries(bands.map((radius, b) => [`${radius}m`, bandTarget[b] ? Math.round((bandCovered[b]! / bandTarget[b]!) * 1000) / 10 : 0])),
    rawCoveragePct: grid.targetCount ? Math.round((coveredCells / grid.targetCount) * 1000) / 10 : 0,
    excludedVoidCells,
    inWorldTargetCells: grid.targetCount - excludedVoidCells,
    missingGeometryCells,
  };
  latencies.sort((a, b) => a - b);
  audit.meshP50Ms = latencies.length ? Math.round(quantile(latencies, 0.5)! * 10) / 10 : null;
  audit.meshP95Ms = latencies.length ? Math.round(quantile(latencies, 0.95)! * 10) / 10 : null;
  audit.meshMaxMs = latencies.length ? Math.round(latencies[latencies.length - 1]! * 10) / 10 : null;
  audit.decodeFailures = audit.manifestFailedModels + audit.meshFailures;
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  audit.rssPeakMB = Math.round(peakRss / 1048576);
  audit.rssGrowthMB = Math.round((peakRss - rssStart) / 1048576);
  return audit;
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
  let globalPeak = baselineRss;
  const layoutResults: LayoutAudit[] = [];
  if (!carsOnly) {
    const selected = layouts.filter(layout => trackFilters.length === 0 || trackFilters.some(filter => String(layout.ordinal) === filter || layout.venue.toLowerCase().includes(filter)));
    const limited = selected.slice(0, Number.isFinite(limit) ? limit : selected.length);
    for (const layout of limited) {
      let result: LayoutAudit;
      try {
        result = await auditLayout(root, layout);
      } catch (error) {
        result = {
          ordinal: layout.ordinal,
          venue: layout.venue,
          ribbon: layout.ribbon,
          mirrorX: fmMirrorsX(layout.ordinal),
          status: 0,
          error: error instanceof Error ? error.message : String(error),
          coldVenueMs: 0,
          rssStartMB: Math.round(process.memoryUsage().rss / 1048576),
          rssAfterVenueMB: 0,
          rssAfterCellsMB: 0,
          rssAfterMeshesMB: 0,
          rssPeakMB: 0,
          rssGrowthMB: 0,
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
      layoutResults.push(result);
      globalPeak = Math.max(globalPeak, result.rssPeakMB * 1048576);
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
        `gap=${gap?.medianAbsGapM === null || gap?.medianAbsGapM === undefined ? "-" : gap.medianAbsGapM.toFixed(3)}`,
        `horiz=${gap?.medianHorizontalM === null || gap?.medianHorizontalM === undefined ? "-" : gap.medianHorizontalM.toFixed(3)}`,
        `cov=${coverage ? coverage.coveragePct.toFixed(1) : "-"}%`,
        `terr=${coverage ? coverage.terrainOnlyPct.toFixed(1) : "-"}%`,
        `meshP95=${result.meshP95Ms ?? "-"}ms`,
        `fail=${result.decodeFailures + result.cellFailures}`,
        result.error ? `ERR=${result.error.slice(0, 80)}` : "",
      ].join(" "));
    }
  }

  const carResults: CarAudit[] = [];
  if (!skipCars) {
    const carIndex = fmCarIndex(root);
    const dimensions = carDimensionsByOrdinal();
    let carIds = [...carIndex.keys()].sort((a, b) => a - b);
    if (carFilter) carIds = carIds.filter(id => String(id) === carFilter);
    if (Number.isFinite(limit) && carsOnly) carIds = carIds.slice(0, limit);
    for (const ordinal of carIds) {
      const start = performance.now();
      let status = 0;
      let bytes = 0;
      let error: string | undefined;
      let bodyLength: number | undefined;
      let halfWheelbase: number | undefined;
      let wheelbaseMatches: boolean | undefined;
      let chassisOk: boolean | undefined;
      const expectedWheelbase = dimensions.get(ordinal);
      try {
        const response = await fmSceneRoutes.request(`/api/replay/fm-scene/car.glb?carId=${ordinal}`);
        status = response.status;
        if (status === 200) {
          const buffer = await response.arrayBuffer();
          bytes = buffer.byteLength;
          const checked = validateCarGlb(buffer, expectedWheelbase);
          error = checked.error;
          bodyLength = checked.bodyLength;
          halfWheelbase = checked.halfWheelbase;
          wheelbaseMatches = checked.wheelbaseMatches;
          chassisOk = checked.chassisOk;
        } else {
          error = await response.text();
        }
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
      carResults.push({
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
      });
      if (carResults.length % 50 === 0) {
        const rssMB = Math.round(process.memoryUsage().rss / 1048576);
        globalPeak = Math.max(globalPeak, process.memoryUsage().rss);
        console.log(`cars ${carResults.length}/${carIds.length} rss=${rssMB}MB last=${ordinal}:${status}`);
      }
    }
  }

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

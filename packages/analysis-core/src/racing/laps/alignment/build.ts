import { slipBalanceDeg } from "../../analysis/laps/physics/vehicle";
import { carriedLapFrames, lapClockSeconds, type CarriedLapFrames } from "../lap-clock";
import { clamp } from "@raceiq/shared/core/numbers";
import { hasWorldPositions, lapPath } from "@raceiq/shared/racing/tracks/path";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { spreadHeldDistances } from "./held-distance";
import type { AlignedLapSet, AlignedLapTrace, WheelAverages, WheelTrace } from "./types";

export interface AlignmentLapInput { lapId: number; lapNumber: number; lapTime: number; isValid: boolean; invalidReason?: string | null; telemetry: TelemetryPacket[]; /** Set when `telemetry` holds only the packets of an alignment window. */ firstPacketIndex?: number; sectorTimes?: number[] | null; sectorStarts?: number[] | null; }
export interface LapSetAlignmentIndex { referenceLapId: number; nominalSpanMeters: number; distancesByLapId: Map<number, number[]>; factsByLapId: Map<number, LapAlignmentFacts>; }
/** What aligning a part of a lap needs to know about the rest of it. */
export interface LapAlignmentFacts {
  /** Null when the lap clock stands still and time comes from summed timestamps. */
  readonly lapClock: { readonly origin: number; readonly carried: CarriedLapFrames | null } | null;
  /** Lowest and highest lap clock of each block of packets; null when the lap can only be aligned whole. */
  readonly clockBlocks: Float64Array | null;
  readonly unmeasuredWheels: readonly WheelField[];
  readonly tireAverages: WheelAverages | null;
  readonly pressureAverages: WheelAverages | null;
  readonly brakeTempAverages: WheelAverages | null;
  readonly sectorStarts: number[] | null;
}
/** The packets of a lap that a distance range is computed from, and the lap clock span that contains them. */
export interface AlignmentWindow { readonly firstPacketIndex: number; readonly packetCount: number; readonly clockStart: number; readonly clockEnd: number; }
const CLOCK_BLOCK_PACKETS = 64;
export interface AlignmentOptions { trackLengthMeters?: number | null; gridStepMeters: number; distanceRangeMeters?: { start: number; end: number }; preparedIndex?: LapSetAlignmentIndex; }
const corners = ["FL", "FR", "RL", "RR"] as const;
const U32 = 4294967296;
const rec = (p: TelemetryPacket) => p as unknown as Record<string, number | undefined>;
const span = (p: TelemetryPacket[]) => { const a = p.find((x) => Number.isFinite(x.DistanceTraveled)); const b = [...p].reverse().find((x) => Number.isFinite(x.DistanceTraveled)); return a && b ? Math.max(0, b.DistanceTraveled - a.DistanceTraveled) : 0; };
function raw(p: TelemetryPacket[]) { const first = p.find((x) => Number.isFinite(x.DistanceTraveled))?.DistanceTraveled ?? 0; let prev = 0; return p.map((x) => { const n = Number.isFinite(x.DistanceTraveled - first) ? Math.max(prev, x.DistanceTraveled - first) : prev; prev = n; return n; }); }
function fractions(p: TelemetryPacket[], total: number) { const vals = p.map((x) => x.iracing?.lapDistancePct); if (vals.filter((x) => Number.isFinite(x)).length < 2) return null; let prev = 0, offset = 0; const out = vals.map((x) => { if (!Number.isFinite(x)) return prev; let n = x! + offset; if (n < prev - .5) { offset++; n = x! + offset; } n = clamp(n, prev, 1); prev = n; return n; }); const a = out[0] ?? 0, b = out.at(-1) ?? a; return b > a ? out.map((x) => (x - a) / (b - a) * total) : null; }
function projected(p: TelemetryPacket[], reference: TelemetryPacket[], total: number) {
  const path = lapPath(reference);
  const recorded = raw(reference);
  const pts = path.x.map((x, i) => ({ x, z: path.z[i], recorded: recorded[i]! })).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.z) && (q.x !== 0 || q.z !== 0));
  if (pts.length < 20) return null;
  const cumulative = [0];
  for (let i = 1; i < pts.length; i++) cumulative.push(cumulative[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  // Uniformly scaled path length drifts from the distance the game records, which segments and corners are measured in.
  const hasRecorded = recorded.at(-1)! > 0;
  let recordedSegment = 0;
  const recordedAt = (progress: number) => {
    if (!hasRecorded) return progress;
    while (recordedSegment < pts.length - 2 && cumulative[recordedSegment + 1] < progress) recordedSegment++;
    const from = cumulative[recordedSegment], length = cumulative[recordedSegment + 1] - from;
    return interp(recordedByPoint, recordedSegment, recordedSegment + 1, length > 0 ? (progress - from) / length : 0);
  };
  const recordedByPoint = pts.map((point) => point.recorded);
  spreadHeldDistances(recordedByPoint, cumulative);
  const result: number[] = [];
  let prev = 0;
  let segmentStart = 0;
  const source = raw(p);
  for (let i = 0; i < p.length; i++) {
    const x = p[i].PositionX, z = p[i].PositionZ;
    if (!Number.isFinite(x) || !Number.isFinite(z) || (x === 0 && z === 0)) {
      result.push(prev);
      continue;
    }
    const inc = i ? Math.max(0, source[i] - source[i - 1]) : 50;
    const low = i ? Math.max(0, prev - 25) : 0;
    const high = Math.min(cumulative.at(-1)!, prev + Math.min(250, Math.max(50, inc * 3)));
    let best = prev, bd = Infinity;
    // Progress never decreases, so segments behind the window cannot re-enter it.
    // Keep boundary segments and traversal order unchanged, including zero-length segments.
    while (segmentStart < pts.length - 2 && cumulative[segmentStart + 1] < low) segmentStart++;
    for (let j = segmentStart; j < pts.length - 1 && cumulative[j] <= high; j++) {
      const dx = pts[j + 1].x - pts[j].x, dz = pts[j + 1].z - pts[j].z;
      const ls = dx * dx + dz * dz;
      const t = clamp(ls ? ((x - pts[j].x) * dx + (z - pts[j].z) * dz) / ls : 0, 0, 1);
      const px = pts[j].x + dx * t, pz = pts[j].z + dz * t;
      const d = Math.hypot(x - px, z - pz);
      const prog = cumulative[j] + (cumulative[j + 1] - cumulative[j]) * t;
      if (prog >= low && prog <= high && d < bd) {
        bd = d;
        best = prog;
      }
    }
    prev = Math.max(prev, Math.min(high, best));
    result.push(prev);
  }
  const distances = result.map(recordedAt);
  const a = distances[0] ?? 0, b = distances.at(-1) ?? a;
  return b > a ? distances.map((x) => (x - a) / (b - a) * total) : null;
}
function choose(inputs: AlignmentLapInput[], length?: number|null) { let best=0; for(let i=1;i<inputs.length;i++){ const a=inputs[best],b=inputs[i]; const aCompleted=a.invalidReason!=="incomplete"&&Number.isFinite(a.lapTime)&&a.lapTime>0,bCompleted=b.invalidReason!=="incomplete"&&Number.isFinite(b.lapTime)&&b.lapTime>0; if(aCompleted!==bCompleted){if(bCompleted)best=i;continue;} if(a.isValid!==b.isValid){if(b.isValid)best=i;continue;} const sa=span(a.telemetry),sb=span(b.telemetry); if(length&&length>0&&Math.abs(sb-length)!==Math.abs(sa-length)){if(Math.abs(sb-length)<Math.abs(sa-length))best=i;continue;}  if(sb>0&&(sa<=0||sb>sa))best=i; } return best; }
export function prepareLapSetAlignmentIndex(inputs: AlignmentLapInput[], options: Omit<AlignmentOptions,"preparedIndex">): LapSetAlignmentIndex { const ri=choose(inputs,options.trackLengthMeters); const ref=inputs[ri]; const nominal=span(ref.telemetry)||Math.max(...inputs.map(x=>span(x.telemetry))); const canProject=nominal>0&&inputs.every(x=>hasWorldPositions(x.telemetry)); let ds=inputs.map(x=>canProject?projected(x.telemetry,ref.telemetry,nominal):null); if(ds.some(x=>!x)){ const fs=inputs.map(x=>fractions(x.telemetry,nominal)); ds=fs.some(x=>!x)?inputs.map(x=>raw(x.telemetry)):fs; } return {referenceLapId:ref.lapId,nominalSpanMeters:nominal,distancesByLapId:new Map(inputs.map((x,i)=>[x.lapId,ds[i]!])),factsByLapId:new Map(inputs.map((x)=>[x.lapId,describeLap(x)]))}; }
const interp=(a: ArrayLike<number>,lo:number,hi:number,t:number)=>a[lo]+(a[hi]-a[lo])*t;
type WheelName = (typeof corners)[number];
const perWheel = (FL: string, FR: string, RL: string, RR: string): Record<WheelName, string> => ({ FL, FR, RL, RR });
const suffixed = (prefix: string) => perWheel(`${prefix}FL`, `${prefix}FR`, `${prefix}RL`, `${prefix}RR`);
/** `carry` repeats the last measured value over packets without one. */
const wheelFields = {
  tireWear: { keys: suffixed("TireWear"), carry: false, allowZero: true },
  tireTemp: { keys: suffixed("TireTemp"), carry: true, allowZero: false },
  tireCoreTemp: { keys: suffixed("TireCarcassTemp"), carry: true, allowZero: false },
  tireCarcassTemp: { keys: suffixed("TireCarcassTempMiddle"), carry: true, allowZero: false },
  tirePressure: { keys: perWheel("TirePressureFrontLeft", "TirePressureFrontRight", "TirePressureRearLeft", "TirePressureRearRight"), carry: true, allowZero: false },
  brakeTemp: { keys: perWheel("BrakeTempFrontLeft", "BrakeTempFrontRight", "BrakeTempRearLeft", "BrakeTempRearRight"), carry: true, allowZero: false },
  suspTravel: { keys: suffixed("NormSuspensionTravel"), carry: false, allowZero: false },
  combinedSlip: { keys: suffixed("TireCombinedSlip"), carry: false, allowZero: false },
} as const;
type WheelField = keyof typeof wheelFields;
const wheelFieldNames = Object.keys(wheelFields) as WheelField[];

function wheelValue(packet: TelemetryPacket, field: WheelField, corner: WheelName): number {
  const { keys, allowZero } = wheelFields[field];
  const value = rec(packet)[keys[corner]];
  return Number.isFinite(value) && (allowZero ? value! >= 0 : value! > 0) ? value! : Number.NaN;
}

const wheelMeasured = (packet: TelemetryPacket, field: WheelField, corner: WheelName) => !Number.isNaN(wheelValue(packet, field, corner));

function wheelMap(p: TelemetryPacket[], distances: ArrayLike<number>, grid: ArrayLike<number>, field: WheelField, unmeasured: readonly WheelField[]): WheelTrace<Float32Array> | null {
  if (unmeasured.includes(field)) return null;
  const out = {} as WheelTrace<Float32Array>;
  for (const corner of corners) {
    const values = p.map((packet) => wheelValue(packet, field, corner));
    if (wheelFields[field].carry) {
      const firstMeasured = values.findIndex((value) => Number.isFinite(value));
      const seed = values[firstMeasured]!;
      for (let i = 0; i < firstMeasured; i++) values[i] = seed;
      let previous = seed;
      for (let i = firstMeasured; i < values.length; i++) {
        if (Number.isFinite(values[i])) previous = values[i]!;
        else values[i] = previous;
      }
    }
    const aligned = new Float32Array(grid.length);
    let sourceIndex = 0;
    for (let i = 0; i < grid.length; i++) {
      while (sourceIndex < distances.length - 1 && distances[sourceIndex + 1]! <= grid[i]!) sourceIndex++;
      const lower = grid[i]! <= distances[0]! ? 0 : sourceIndex;
      const upper = grid[i]! >= distances[distances.length - 1]!
        ? distances.length - 1
        : Math.min(distances.length - 1, sourceIndex + 1);
      const t = upper === lower
        ? 0
        : clamp((grid[i]! - distances[lower]!) / (distances[upper]! - distances[lower]!), 0, 1);
      aligned[i] = values[lower]! + (values[upper]! - values[lower]!) * t;
    }
    out[corner] = aligned;
  }
  return out;
}

function averages(p: TelemetryPacket[], field: WheelField): WheelAverages | null {
  const out = {} as WheelAverages;
  for (const corner of corners) {
    const values = p
      .map((packet) => wheelValue(packet, field, corner))
      .filter((value) => !Number.isNaN(value));
    if (!values.length) return null;
    out[corner] = values.reduce((sum, value) => sum + value, 0) / values.length;
  }
  return out;
}
const hasPosition = ({ PositionX: x, PositionZ: z }: TelemetryPacket) => Number.isFinite(x) && Number.isFinite(z) && (x !== 0 || z !== 0);

function clockBlocks(packets: readonly TelemetryPacket[], clock: Float64Array): Float64Array | null {
  if (!packets.every(hasPosition)) return null;
  const blocks = new Float64Array(2 * Math.ceil(clock.length / CLOCK_BLOCK_PACKETS));
  for (let block = 0; block < blocks.length / 2; block++) {
    let low = Infinity, high = -Infinity;
    for (const value of clock.subarray(block * CLOCK_BLOCK_PACKETS, (block + 1) * CLOCK_BLOCK_PACKETS)) {
      if (!Number.isFinite(value)) return null;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    blocks[2 * block] = low;
    blocks[2 * block + 1] = high;
  }
  return blocks;
}

function describeLap({ telemetry, sectorStarts }: AlignmentLapInput): LapAlignmentFacts {
  const clock = lapClockSeconds(telemetry);
  const standsStill = clock.at(-1)! - clock[0]! < 1;
  return {
    lapClock: standsStill ? null : { origin: clock[0]!, carried: carriedLapFrames(telemetry) },
    clockBlocks: standsStill ? null : clockBlocks(telemetry, clock),
    unmeasuredWheels: wheelFieldNames.filter((field) => corners.some((corner) => !telemetry.some((packet) => wheelMeasured(packet, field, corner)))),
    tireAverages: averages(telemetry, "tireTemp"),
    pressureAverages: averages(telemetry, "tirePressure"),
    brakeTempAverages: averages(telemetry, "brakeTemp"),
    sectorStarts: sectorStarts ?? null,
  };
}

function elapsedSeconds(packets: readonly TelemetryPacket[], offset: number, { lapClock }: LapAlignmentFacts): number[] {
  if (lapClock) {
    const { origin, carried } = lapClock;
    return packets.map(({ CurrentLap }, index) => (carried && offset + index < carried.count ? CurrentLap - carried.lineClock : CurrentLap) - origin);
  }
  const times = [0];
  for (let i = 1; i < packets.length; i++) {
    let elapsed = packets[i]!.TimestampMS - packets[i - 1]!.TimestampMS;
    if (elapsed < 0) elapsed += U32;
    times[i] = times[i - 1]! + elapsed / 1000;
  }
  return times;
}

function align(input: AlignmentLapInput, lapDistances: number[], facts: LapAlignmentFacts, grid: ArrayLike<number>, allSpan: number): AlignedLapTrace {
  const src = input.telemetry, offset = input.firstPacketIndex ?? 0, n = grid.length;
  const d = input.firstPacketIndex === undefined ? lapDistances : lapDistances.slice(offset, offset + src.length);
  let integratedPath: ReturnType<typeof lapPath> | undefined;
  const pathAt = (axis: "x" | "z", i: number) => (integratedPath ??= lapPath(src))[axis][i]!;
  const posX = src.map((x, i) => hasPosition(x) ? x.PositionX : pathAt("x", i));
  const posZ = src.map((x, i) => hasPosition(x) ? x.PositionZ : pathAt("z", i));
  const fields = { speedMps: src.map(x => x.Speed), positionY: src.map(x => x.PositionY ?? NaN), throttle: src.map(x => clamp(x.Accel > 1 ? x.Accel / 255 : x.Accel, 0, 1)), brake: src.map(x => clamp(x.Brake > 1 ? x.Brake / 255 : x.Brake, 0, 1)), steer: src.map(x => clamp(x.Steer / 128, -1, 1)), rpm: src.map(x => x.CurrentEngineRpm), positionX: posX, positionZ: posZ, yaw: src.map(x => x.Yaw), fuel: src.map(x => x.Fuel) };
  const times = elapsedSeconds(src, offset, facts);
  const nearest = new Uint32Array(n);
  const out = { lapId: input.lapId, lapNumber: input.lapNumber, lapTime: input.lapTime, isValid: input.isValid, frac: new Float32Array(n), sourceIndices: new Uint32Array(n), speedMps: new Float32Array(n), positionY: new Float32Array(n), throttle: new Float32Array(n), brake: new Float32Array(n), steer: new Float32Array(n), rpm: new Float32Array(n), gear: new Uint8Array(n), positionX: new Float32Array(n), positionZ: new Float32Array(n), yaw: new Float32Array(n), elapsedTimeS: new Float32Array(n), fuel: new Float32Array(n) } as AlignedLapTrace;
  for (let j = 0, si = 0; j < n; j++) { while (si < d.length - 1 && d[si + 1]! <= grid[j]!) si++; const lo = grid[j]! <= d[0]! ? 0 : si, hi = grid[j]! >= d[d.length - 1]! ? d.length - 1 : Math.min(d.length - 1, si + 1), t = hi === lo ? 0 : clamp((grid[j]! - d[lo]!) / (d[hi]! - d[lo]!), 0, 1); nearest[j] = t < .5 ? lo : hi; out.sourceIndices[j] = offset + nearest[j]!; out.frac[j] = allSpan ? grid[j]! / allSpan : 0; for (const k of Object.keys(fields)) (out[k as keyof typeof fields] as Float32Array)[j] = interp(fields[k as keyof typeof fields], lo, hi, t); out.elapsedTimeS[j] = interp(times, lo, hi, t); out.gear[j] = Math.max(0, Math.round(src[t < .5 ? lo : hi]!.Gear)); }
  for (const field of wheelFieldNames) out[field] = wheelMap(src, d, grid, field, facts.unmeasuredWheels);
  let bal = new Float32Array(n), lat = new Float32Array(n), lon = new Float32Array(n), hasBal = false, hasLat = false, hasLon = false; for (let j = 0; j < n; j++) { const p = src[nearest[j]!]!; bal[j] = slipBalanceDeg(p); lat[j] = p.AccelerationX / 9.81; lon[j] = p.AccelerationZ / 9.81; hasBal ||= bal[j] !== 0; hasLat ||= lat[j] !== 0; hasLon ||= lon[j] !== 0; } out.balanceDeg = hasBal ? bal : null; out.latG = hasLat ? lat : null; out.longG = hasLon ? lon : null;
  out.tireAverages = facts.tireAverages; out.pressureAverages = facts.pressureAverages; out.brakeTempAverages = facts.brakeTempAverages; out.sectorTimes = input.sectorTimes ?? null; out.sectorStarts = facts.sectorStarts; return out;
}

function alignmentGrid({ nominalSpanMeters: total }: LapSetAlignmentIndex, options: AlignmentOptions) {
  const start = clamp(options.distanceRangeMeters?.start ?? 0, 0, total), end = clamp(options.distanceRangeMeters?.end ?? total, start, total);
  const step = Math.max(options.gridStepMeters > 0 ? options.gridStepMeters : 1, (end - start) / 49999);
  const count = Math.min(50000, Math.max(1, Math.ceil((end - start) / step) + 1));
  return { start, end, step, grid: Float32Array.from({ length: count }, (_, i) => i === count - 1 ? end : start + i * step) };
}

export function alignLapSet(inputs: AlignmentLapInput[], options: AlignmentOptions): AlignedLapSet {
  if (!inputs.length) throw new Error("At least one lap required");
  const index = options.preparedIndex ?? prepareLapSetAlignmentIndex(inputs, options);
  const total = index.nominalSpanMeters;
  const { start, end, step, grid } = alignmentGrid(index, options);
  return {
    distanceMeters: grid, distanceFractions: Float32Array.from(grid, (x) => total ? x / total : 0), nominalSpanMeters: total, distanceStartMeters: start, distanceEndMeters: end,
    stepMeters: grid.length > 1 ? grid[1]! - grid[0]! : step, referenceLapId: index.referenceLapId,
    laps: inputs.map((x) => align(x, index.distancesByLapId.get(x.lapId)!, index.factsByLapId.get(x.lapId)!, grid, total)),
  };
}

/** Packets each lap needs for the requested distance range. Laps that can only be aligned whole are left out. */
export function findAlignmentWindows(index: LapSetAlignmentIndex, options: AlignmentOptions): Map<number, AlignmentWindow> {
  const { grid } = alignmentGrid(index, options);
  const from = grid[0]!, to = grid.at(-1)!;
  const windows = new Map<number, AlignmentWindow>();
  for (const [lapId, distances] of index.distancesByLapId) {
    const blocks = index.factsByLapId.get(lapId)?.clockBlocks;
    if (!blocks || distances.length === 0) continue;
    const firstPacketIndex = Math.max(0, firstIndexWhere(distances, (distance) => distance >= from) - 1);
    const lastPacketIndex = Math.min(distances.length - 1, firstIndexWhere(distances, (distance) => distance > to));
    let clockStart = Infinity, clockEnd = -Infinity;
    for (let block = Math.floor(firstPacketIndex / CLOCK_BLOCK_PACKETS); block <= Math.floor(lastPacketIndex / CLOCK_BLOCK_PACKETS); block++) {
      clockStart = Math.min(clockStart, blocks[2 * block]!);
      clockEnd = Math.max(clockEnd, blocks[2 * block + 1]!);
    }
    windows.set(lapId, { firstPacketIndex, packetCount: lastPacketIndex - firstPacketIndex + 1, clockStart, clockEnd });
  }
  return windows;
}

function firstIndexWhere(sorted: readonly number[], matches: (value: number) => boolean): number {
  let low = 0, high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (matches(sorted[middle]!)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** False when a value carried over from before the window is needed, so the lap has to be aligned whole. */
export function windowStartsMeasured(facts: LapAlignmentFacts, window: AlignmentWindow, first: TelemetryPacket): boolean {
  return window.firstPacketIndex === 0 || wheelFieldNames.every((field) => !wheelFields[field].carry || facts.unmeasuredWheels.includes(field) || corners.every((corner) => wheelMeasured(first, field, corner)));
}

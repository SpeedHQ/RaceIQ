import { pitLaneState } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { defineLapRangeJob } from "@raceiq/backend-core/db/lap-range-fan-out";
import type { LapRange } from "@raceiq/backend-core/db/lap-range";
import type { LapRangeResult } from "@raceiq/backend-core/db/lap-range-queries";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { valueAtDistance } from "./compare-evidence";
import { computeCornerMetrics, significantBrakeZones } from "./corner-data";

export interface ComparedCorner {
  readonly label: string;
  /** Track segments are fractions of each lap's own distance; stored and detected corners are metres from lap start. */
  readonly unit: "fraction" | "metres";
  readonly start: number;
  readonly end: number;
  /** End of the preceding corner, in the same unit as start/end. */
  readonly previousEnd?: number;
  readonly previousStart?: number;
  readonly touchesNext?: boolean;
}

interface CornerPassParams {
  readonly gameId: string;
  readonly trackId: string;
  readonly corner: ComparedCorner;
  readonly speedUnit: "kmh" | "mph";
  /** Lap length the first read was sized with; each lap checks it against its own distance. */
  readonly assumedLapMetres: number;
}

export const cornerPassMetrics = ["seconds", "entrySpeed", "minSpeed", "exitSpeed", "brakingPointM", "throttlePointM"] as const;
export type CornerPassMetric = (typeof cornerPassMetrics)[number];
type UncleanReason = "reversing" | "stationary" | "pit";

export interface CornerPass extends Readonly<Record<CornerPassMetric, number | null>> {
  readonly lapNumber: number;
  readonly lapTime: number;
  readonly invalidReason: string | null;
  readonly lapMetres: number;
  readonly missing: Partial<Record<CornerPassMetric, string>>;
  readonly unclean: UncleanReason[];
}

const BRAKING_SEARCH_METRES = 300;
const STATIONARY_METRES_PER_SECOND = 0.5;
const ROLLBACK_METRES = 1;
const LONGEST_SAMPLE_GAP_SECONDS = 1;
const REVERSE_GEAR = 0;

export function cornerPassRange(corner: ComparedCorner, lapMetres: number, approachMetres = BRAKING_SEARCH_METRES * 1.1): LapRange {
  const scale = corner.unit === "fraction" ? 1 : 1 / lapMetres;
  return {
    axis: "distance",
    start: Math.min(1, Math.max(0, corner.start * scale - approachMetres / lapMetres)),
    // Read past a shared entry so a held pedal is distinguishable from release at the boundary.
    end: Math.min(1, corner.end * scale + (corner.touchesNext ? 1 / lapMetres : 0)),
  };
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function packetNumbers({ runs }: LapRangeResult): number[] {
  return runs.flatMap(({ firstPacketIndex, packetCount }) => Array.from({ length: packetCount }, (_, index) => firstPacketIndex + index));
}

function cornerSeconds(packets: readonly TelemetryPacket[], numbers: readonly number[], clock: readonly number[], entry: number, exit: number, start: number, end: number): number | string {
  if (entry < 0 || exit < 0) return "corner boundary not recorded";
  const crossings: number[] = [];
  for (const [index, distance] of [[entry, start], [exit, end]] as const) {
    if (packets[index]!.DistanceTraveled !== distance) {
      if (index === 0 || numbers[index - 1] !== numbers[index]! - 1) return "corner boundary not recorded";
      if (clock[index]! - clock[index - 1]! > LONGEST_SAMPLE_GAP_SECONDS) return "recording gap at the corner boundary";
    }
    crossings.push(valueAtDistance(packets, clock, distance, index, "CurrentLap"));
  }
  const seconds = round(crossings[1]! - crossings[0]!, 3);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : "lap clock does not move forward in this corner";
}

function uncleanReasons(pass: readonly TelemetryPacket[]): UncleanReason[] {
  let furthest = -Infinity, reversing = false, stationary = false, pit = false;
  for (const packet of pass) {
    furthest = Math.max(furthest, packet.DistanceTraveled);
    const still = packet.Speed <= STATIONARY_METRES_PER_SECOND;
    stationary ||= still;
    reversing ||= furthest - packet.DistanceTraveled > ROLLBACK_METRES || (packet.Gear === REVERSE_GEAR && !still);
    pit ||= pitLaneState(packet) === true;
  }
  return [...(reversing ? ["reversing" as const] : []), ...(stationary ? ["stationary" as const] : []), ...(pit ? ["pit" as const] : [])];
}

interface CornerBounds {
  readonly firstDistance: number;
  readonly lapMetres: number;
  readonly startMetres: number;
  readonly endMetres: number;
}

type RangeReader = (range: LapRange) => Promise<LapRangeResult>;
type CornerMetrics = ReturnType<typeof computeCornerMetrics>[number];

function cornerBounds({ facts, axisAvailable }: LapRangeResult, corner: ComparedCorner): CornerBounds {
  const { firstDistance, lastDistance } = facts;
  if (!axisAvailable || firstDistance === null || lastDistance === null || !(lastDistance > firstDistance)) throw new Error("Lap has no recorded track distance");
  const lapMetres = lastDistance - firstDistance;
  const scale = corner.unit === "fraction" ? lapMetres : 1;
  return { firstDistance, lapMetres, startMetres: corner.start * scale, endMetres: corner.end * scale };
}

/** Reads further back only for an initially clipped braking zone that reaches the relevant approach. */
async function readCornerWithBraking(firstRead: LapRangeResult, { corner, speedUnit, assumedLapMetres }: CornerPassParams, bounds: CornerBounds, read: RangeReader): Promise<{ found: LapRangeResult; metrics: CornerMetrics }> {
  const { firstDistance, lapMetres, startMetres, endMetres } = bounds;
  const scale = corner.unit === "fraction" ? lapMetres : 1;
  const previousEnd = (corner.previousEnd ?? -Infinity) * scale;
  const previousStart = corner.previousStart == null ? undefined : corner.previousStart * scale;
  const approachStart = Math.max(startMetres - BRAKING_SEARCH_METRES, previousEnd);
  const definition = { index: 0, label: corner.label, distanceStart: startMetres, distanceEnd: endMetres, previousEnd, previousStart, touchesNext: corner.touchesNext };
  let loaded = cornerPassRange(corner, assumedLapMetres);
  let found = firstRead;
  for (let approach = BRAKING_SEARCH_METRES; ; approach *= 2) {
    const needed = cornerPassRange(corner, lapMetres, approach);
    if (loaded.start > needed.start || loaded.end < needed.end) {
      found = await read(needed);
      loaded = needed;
    }
    const [metrics] = computeCornerMetrics(found.packets, [definition], speedUnit, firstDistance, undefined, BRAKING_SEARCH_METRES);
    if (!metrics) throw new Error("No telemetry recorded in this corner");
    const firstZone = significantBrakeZones(found.packets, firstDistance)[0];
    const brakingStartsEarlier = found.firstPacketIndex !== 0 && firstZone?.onset === null && firstZone.releaseDistance > approachStart;
    if (!brakingStartsEarlier || needed.start === 0) return { found, metrics };
  }
}

function throttleAfterSlowest(pass: readonly TelemetryPacket[]): TelemetryPacket | undefined {
  let slowest = 0;
  for (let index = 1; index < pass.length; index++) if (pass[index]!.Speed < pass[slowest]!.Speed) slowest = index;
  return pass.slice(slowest).find(({ Accel }) => Accel / 255 > 0.5);
}

export async function measureCornerPass(firstRead: LapRangeResult, params: CornerPassParams, read: RangeReader): Promise<CornerPass> {
  const { lap, facts } = firstRead;
  if (lap.gameId !== params.gameId || lap.trackId !== params.trackId) throw new Error("Lap is from another game or track");
  const bounds = cornerBounds(firstRead, params.corner);
  const { firstDistance, lapMetres, startMetres, endMetres } = bounds;
  const { found, metrics: measured } = await readCornerWithBraking(firstRead, params, bounds, read);
  const { packets } = found;

  const numbers = packetNumbers(found);
  const carried = facts.carriedFrames;
  const clock = packets.map(({ CurrentLap }, index) => (carried && numbers[index]! < carried.count ? CurrentLap - carried.lineClock : CurrentLap));
  const start = firstDistance + startMetres, end = firstDistance + endMetres;
  const entry = packets.findIndex(({ DistanceTraveled }) => DistanceTraveled >= start);
  const exit = packets.findIndex(({ DistanceTraveled }, index) => index >= entry && DistanceTraveled >= end);
  const inCorner = ({ DistanceTraveled }: TelemetryPacket) => DistanceTraveled >= start && DistanceTraveled <= end;
  const lastInside = packets.findLastIndex(inCorner);
  const pass = packets.slice(packets.findIndex(inCorner), Math.max(exit, lastInside) + 1);

  const missing: CornerPass["missing"] = {};
  const seconds = cornerSeconds(packets, numbers, clock, entry, exit, start, end);
  if (typeof seconds === "string") missing.seconds = seconds;
  const speed = (metric: "entrySpeed" | "minSpeed" | "exitSpeed") => {
    const value = measured[metric];
    if (Number.isFinite(value)) return round(value, 1);
    missing[metric] = "speed not recorded";
    return null;
  };
  const throttle = throttleAfterSlowest(pass);
  if (!throttle) missing.throttlePointM = "throttle stayed at or below 50% after the slowest point";
  if (measured.brakeOnsetDistanceM == null) missing.brakingPointM = "no significant brake onset observed in the recorded approach or corner";

  return {
    lapNumber: lap.lapNumber,
    lapTime: lap.lapTime,
    invalidReason: lap.invalidReason ?? null,
    lapMetres,
    seconds: typeof seconds === "number" ? seconds : null,
    entrySpeed: speed("entrySpeed"),
    minSpeed: speed("minSpeed"),
    exitSpeed: speed("exitSpeed"),
    brakingPointM: measured.brakeOnsetDistanceM == null ? null : round(measured.brakeOnsetDistanceM, 1),
    throttlePointM: throttle ? round(throttle.DistanceTraveled - start, 1) : null,
    missing,
    unclean: uncleanReasons(pass),
  };
}

export const cornerPassJob = defineLapRangeJob("corner-pass", measureCornerPass);

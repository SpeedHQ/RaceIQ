import { DEFAULT_SECTORS, getTrackSectorsByName } from "@raceiq/shared/racing/tracks/sectors";
import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { parseCsvLine } from "@raceiq/shared/core/csv";
import { readCatalogText } from "@raceiq/shared/platform/runtime/game-catalog";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { TrackSectors } from "@raceiq/shared/racing/tracks/sectors";

interface NativeSectorTimeline {
  sectorCount: number;
  times: number[];
  boundaryIndices: number[];
  sectorStarts: number[];
}

/** Split a lap at geometry sector fractions of the distance it covered. */
export function computeDistanceSectorTimes(packets: readonly TelemetryPacket[], clock: Float64Array, lapTime: number, { s1End, s2End }: TrackSectors): number[] | null {
  const startDist = packets[0].DistanceTraveled;
  const lapDist = packets[packets.length - 1].DistanceTraveled - startDist;
  if (lapDist < 100) return null;
  let sector = 0;
  let sectorStart = clock[0];
  let s1 = 0;
  let s2 = 0;
  for (let index = 0; index < packets.length; index++) {
    const packet = packets[index];
    const fraction = (packet.DistanceTraveled - startDist) / lapDist;
    const expected = fraction < s1End ? 0 : fraction < s2End ? 1 : 2;
    if (expected <= sector) continue;
    const elapsed = clock[index] - sectorStart;
    if (sector === 0) s1 = elapsed;
    else if (sector === 1) s2 = elapsed;
    sectorStart = clock[index];
    sector = expected;
  }
  const s3 = lapTime - s1 - s2;
  return s1 > 0 && s2 > 0 && s3 > 0 ? [s1, s2, s3] : null;
}

export function computeNativeSectorTimeline(
  packets: readonly TelemetryPacket[],
  lapTime: number,
  getLayout: (packet: TelemetryPacket) => { starts: number[]; lapFraction?: number } | undefined,
): NativeSectorTimeline | null {
  const layouts = packets.map(getLayout);
  const starts = layouts.find((layout) => layout?.starts.length)?.starts;
  if (!starts || starts.length < 2 || !Number.isFinite(starts[0]) || starts[0] < 0 || starts[0] >= 1e-6 || starts.some((value, index) => !Number.isFinite(value) || value < 0 || value >= 1 || (index > 0 && value <= starts[index - 1]))) return null;
  const boundaryIndices = starts.slice(1).map((boundary) => layouts.findIndex((layout) => (layout?.lapFraction ?? -1) >= boundary));
  if (boundaryIndices.some((index) => index <= 0)) return null;
  const clock = lapClockSeconds(packets);
  const startTime = clock[0];
  const times: number[] = [];
  let previousBoundaryTime = 0;
  for (const boundaryIndex of boundaryIndices) {
    const boundaryTime = clock[boundaryIndex] - startTime;
    times.push(boundaryTime - previousBoundaryTime);
    previousBoundaryTime = boundaryTime;
  }
  times.push(lapTime - previousBoundaryTime);
  if (times.some((time) => time <= 0)) return null;
  return { sectorCount: starts.length, times, boundaryIndices, sectorStarts: [...starts] };
}

export interface SectorPolicy {
  /**
   * Game-owned sector times for a lap. `geometry` holds the track's sector fractions. `null` means
   * the lap has no usable sectors; `undefined` falls back to distance splits. Defaults to distance splits.
   */
  resolveSectors?(packets: readonly TelemetryPacket[], lapTime: number, geometry: TrackSectors): number[] | null | undefined;
}

export interface SectorComputationOptions {
  /** Required so a caller cannot silently replace game-reported sectors with geometry splits. */
  policy: SectorPolicy | undefined;
  /** Optional host-resolved geometry sectors; otherwise packaged RaceIQ ordinal fallback. */
  sectors?: TrackSectors;
  nextLapPacket?: TelemetryPacket;
}

/** Sectors of the legacy FM ordinals. Built when this module loads, because laps are computed while telemetry arrives. */
const sectorsByOrdinal = new Map(readCatalogText("fm-2023", "tracks.csv").split(/\r?\n/).slice(1).flatMap((line): [number, TrackSectors][] => {
  const [ordinal, name] = parseCsvLine(line);
  return ordinal && name ? [[Number(ordinal), getTrackSectorsByName(name)]] : [];
}));

function computeRaceRoomSectors(packets: readonly TelemetryPacket[], lapTime: number, next: SectorComputationOptions["nextLapPacket"]): number[] | null {
  const last = packets.at(-1);
  const cumulative = last && next?.LapNumber === last.LapNumber + 1 ? next.raceroom?.previousSectorTimes : undefined;
  if (cumulative?.length === 3) {
    const [first, second, finish] = cumulative as [number, number, number];
    if (first > 0 && first < second && second < finish && Math.abs(finish - lapTime) <= 0.001)
      return [first, second - first, finish - second];
  }
  return computeNativeSectorTimeline(packets, lapTime, packet => {
    const data = packet.raceroom;
    return data && { starts: data.sectorStarts, lapFraction: data.lapFraction };
  })?.times ?? null;
}

/** Pure sector computation. Explicit host geometry sectors take precedence over packaged fallback. */
export function computeLapSectors(trackId: string, gameId: TelemetryPacket["gameId"], packets: readonly TelemetryPacket[], lapTime: number, options: SectorComputationOptions): number[] | null {
  if (packets.length < 50) return null;
  if (gameId === "raceroom") return computeRaceRoomSectors(packets, lapTime, options.nextLapPacket);
  const packagedSectors = /^\d+$/.test(trackId) ? sectorsByOrdinal.get(Number(trackId)) ?? DEFAULT_SECTORS : DEFAULT_SECTORS;
  const geometry = options.sectors ?? packagedSectors;
  const resolved = options.policy?.resolveSectors?.(packets, lapTime, geometry);
  if (resolved !== undefined) return resolved;
  const clock = lapClockSeconds(packets);
  if (clock[0] > 10) return null;
  return computeDistanceSectorTimes(packets, clock, lapTime, geometry);
}

import { DEFAULT_SECTORS, getTrackSectorsByName } from "@raceiq/shared/racing/tracks/sectors";
import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { TRACK_NAME_BY_ORDINAL } from "./generated-sector-ordinal-map";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TrackSectors } from "@raceiq/shared/racing/tracks/sectors";

export interface NativeSectorTimeline {
  sectorCount: number;
  times: number[];
  boundaryIndices: number[];
  sectorStarts: number[];
}

function computeDistanceSectorTimes(packets: TelemetryPacket[], clock: Float64Array, lapTime: number, s1End: number, s2End: number): number[] | null {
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

/** Native AMS2 splits are taken only from samples this close (s) to the recorded lap time. */
const AMS2_SECTOR_LAP_TOLERANCE_S = 0.25;
/** Float tolerance (s) between the summed current-lap splits and the lap timer. */
const AMS2_SECTOR_SUM_TOLERANCE_S = 0.01;
/** AMS2 lap distance (m) past the line that still counts as a captured timed start. */
export const AMS2_START_LINE_WINDOW_M = 30;

/** AMS2: native current-lap sector splits, else distance split from the timed start. */
function computeAMS2Sectors(packets: TelemetryPacket[], lapTime: number, s1End: number, s2End: number): number[] | null {
  const first = packets[0];
  // Sector 3 is still counting in the last samples before the finish line.
  const native = packets.findLast((packet) => {
    const times = packet.ams2?.currentSectorTimes;
    return packet.LapNumber === first.LapNumber && packet.sessionUID === first.sessionUID &&
      times?.every(time => Number.isFinite(time) && time > 0) &&
      Math.abs(packet.CurrentLap - lapTime) <= AMS2_SECTOR_LAP_TOLERANCE_S &&
      Math.abs(times[0] + times[1] + times[2] - packet.CurrentLap) <= AMS2_SECTOR_SUM_TOLERANCE_S &&
      times[0] + times[1] < lapTime;
  })?.ams2?.currentSectorTimes;
  if (native) return [native[0], native[1], lapTime - native[0] - native[1]];
  if (first.CurrentLap > 10) return null;
  if (first.ams2?.sessionType === "race" && first.LapNumber === 1 && first.CurrentLap < 0) {
    // The grid can report a position from before the start resets lap distance.
    const startIndex = packets.findIndex((packet, index) => index > 0 &&
      packet.CurrentLap >= 0 && packet.CurrentLap < 1 &&
      packet.DistanceTraveled >= 0 && packet.DistanceTraveled <= AMS2_START_LINE_WINDOW_M);
    if (startIndex > 0) packets = packets.slice(startIndex);
  }
  return computeDistanceSectorTimes(packets, lapClockSeconds(packets), lapTime, s1End, s2End);
}

export function computeNativeSectorTimeline(
  packets: TelemetryPacket[],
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

export interface SectorComputationOptions {
  /** Optional host-resolved geometry sectors; otherwise packaged RaceIQ ordinal fallback. */
  sectors?: TrackSectors;
  nextLapPacket?: TelemetryPacket;
  accLiveSectors?: { s1: number; s2: number };
}

/** Resolve the legacy FM ordinal catalog without loading runtime catalog files. */
export function getPackagedTrackSectorsByOrdinal(ordinal: number): TrackSectors {
  const trackName = TRACK_NAME_BY_ORDINAL[ordinal];
  return trackName ? getTrackSectorsByName(trackName) : DEFAULT_SECTORS;
}

/** Pure sector computation. Explicit host geometry sectors take precedence over packaged fallback. */
export function computeLapSectors(trackId: string, gameId: GameId, packets: TelemetryPacket[], lapTime: number, options: SectorComputationOptions = {}): number[] | null {
  if (packets.length < 50) return null;
  if (gameId === "raceroom") {
    const last = packets.at(-1);
    const next = options.nextLapPacket;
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
  const packagedSectors = /^\d+$/.test(trackId) ? getPackagedTrackSectorsByOrdinal(Number(trackId)) : DEFAULT_SECTORS;
  const { s1End, s2End } = options.sectors ?? packagedSectors;
  if (gameId === "ams2") return computeAMS2Sectors(packets, lapTime, s1End, s2End);
  if (gameId === "iracing") {
    // iRacing reports lap fraction directly; it is exact where distance deltas drift across the line.
    const starts = [0, s1End, s2End];
    return computeNativeSectorTimeline(packets, lapTime, (packet) => ({ starts, lapFraction: packet.iracing?.lapDistancePct }))?.times ?? null;
  }
  if (gameId === "lmu") {
    const native = packets.findLast((packet) => (packet.lmu?.lastSector1 ?? 0) > 0 && (packet.lmu?.lastSector2 ?? 0) > 0);
    if (native?.lmu?.lastSector1 !== undefined && native.lmu.lastSector2 !== undefined) {
      const s1 = native.lmu.lastSector1;
      const s2 = native.lmu.lastSector2 - s1;
      const s3 = lapTime - native.lmu.lastSector2;
      if (Number.isFinite(lapTime) && s2 > 0 && s3 > 0) return [s1, s2, s3];
    }
  }
  let s1 = 0, s2 = 0;
  if (gameId === "f1-2025") {
    let completedLapNum = 0;
    for (const packet of packets) completedLapNum = Math.max(completedLapNum, packet.LapNumber ?? 0);
    if (completedLapNum > 0) {
      for (let i = packets.length - 1; i >= 0; i--) {
        const entry = packets[i].f1?.lapSectors?.[completedLapNum];
        if (entry && entry.s1 > 0 && entry.s2 > 0 && entry.s3 > 0) { s1 = entry.s1; s2 = entry.s2; break; }
      }
    }
    if (s1 === 0 || s2 === 0) {
      for (const p of packets) {
        if (p.LapNumber !== completedLapNum) continue;
        if ((p.f1?.sector1Time ?? 0) > 0) s1 = p.f1!.sector1Time;
        if ((p.f1?.sector2Time ?? 0) > 0) s2 = p.f1!.sector2Time;
      }
    }
    if (s1 === 0 || s2 === 0) return null;
    const s3 = lapTime - s1 - s2;
    if (s3 <= 0) return null;
    return [s1, s2, s3];
  }
  const accLiveSectors = options.accLiveSectors;
  const clock = lapClockSeconds(packets);
  if (s1 === 0 && s2 === 0 && gameId === "acc" && accLiveSectors && accLiveSectors.s1 > 0 && accLiveSectors.s2 > 0) { s1 = accLiveSectors.s1; s2 = accLiveSectors.s2; }
  if (s1 === 0 && s2 === 0 && gameId === "acc") {
    let prevIdx = packets[0].acc?.currentSectorIndex ?? -1;
    let sectorStart = clock[0];
    for (let index = 0; index < packets.length; index++) {
      const idx = packets[index].acc?.currentSectorIndex ?? prevIdx;
      if (idx !== prevIdx) {
        const elapsed = clock[index] - sectorStart;
        if (prevIdx === 0) s1 = elapsed;
        else if (prevIdx === 1) s2 = elapsed;
        sectorStart = clock[index];
        prevIdx = idx;
      }
    }
  }
  if (s1 === 0 || s2 === 0) {
    if (clock[0] > 10) return null;
    return computeDistanceSectorTimes(packets, clock, lapTime, s1End, s2End);
  }
  const s3 = lapTime - s1 - s2;
  if (s3 > 0) return [s1, s2, s3];
  return computeDistanceSectorTimes(packets, clock, lapTime, s1End, s2End);
}

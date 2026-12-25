import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getLapById, getLapMetaForProfileScope } from "../db/lap-read-queries";
import { MIN_REFERENCE_COVERAGE, extractInputMarkers, lapPositions, type MarkerReferenceLap } from "./input-markers";
import type { LapReferenceTrace } from "./sector-tracker";

const CANDIDATE_LIMIT = 5;

export interface AllTimeBestLap extends MarkerReferenceLap {
  trace: LapReferenceTrace;
  sectors: readonly number[];
}

/** Time over distance of one recorded lap; frames that do not advance are left out. */
export function traceOfLap(packets: readonly TelemetryPacket[], lapTimeS: number, trackLengthM: number): LapReferenceTrace {
  const positions = lapPositions(packets, packets[0]?.DistanceTraveled ?? 0, trackLengthM);
  const distancesM: number[] = [];
  const timesS: number[] = [];
  for (const [index, { CurrentLap }] of packets.entries()) {
    const distanceM = positions[index]!;
    if (!(distanceM > (distancesM.at(-1) ?? -Infinity)) || !(CurrentLap >= (timesS.at(-1) ?? 0))) continue;
    distancesM.push(distanceM);
    timesS.push(CurrentLap);
  }
  return { source: "session-best", lapTimeS, distancesM: Float64Array.from(distancesM), timesS: Float64Array.from(timesS) };
}

/** Reads lap files, so it must not run on the live worker's thread. */
export async function loadAllTimeBestLap(gameId: GameId, carId: string, trackId: string, trackLengthM: number): Promise<AllTimeBestLap | null> {
  const metas = await getLapMetaForProfileScope(gameId, carId, trackId);
  const candidates = metas
    .filter((lap) => lap.isValid && isPaceLap(lap.classification) && lap.lapTime > 0)
    .sort((a, b) => a.lapTime - b.lapTime)
    .slice(0, CANDIDATE_LIMIT);
  for (const { id, lapTime, sectorTimes } of candidates) {
    const packets = (await getLapById(id))?.telemetry;
    if (!packets?.length) continue;
    const { brakes, throttles, coverageM } = extractInputMarkers(packets, packets[0]!.DistanceTraveled, trackLengthM);
    if (coverageM < trackLengthM * MIN_REFERENCE_COVERAGE) continue;
    return { lapTimeS: lapTime, brakes, throttles, sectors: sectorTimes ?? [], trace: traceOfLap(packets, lapTime, trackLengthM) };
  }
  return null;
}

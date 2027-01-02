import { isPaceLap, isWholeLap } from "@raceiq/shared/racing/lap-classification";
import type { EngineerLapRecord, EngineerLapRecords } from "@raceiq/shared/racing/live/engineer-questions";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

const MAX_SESSIONS = 12;
const MAX_LAPS_PER_SESSION = 30;

const fastestOf = (laps: readonly LapMeta[]): LapMeta | null =>
  laps.reduce<LapMeta | null>((best, lap) => best === null || lap.lapTime < best.lapTime ? lap : best, null);

const isRecordLap = ({ isValid, classification }: LapMeta): boolean => isValid && isPaceLap(classification);

const MAX_OTHER_CARS = 15;

/** The driver's best laps on the track with every other car, fastest first. */
export function otherCarRecords(laps: readonly LapMeta[], carId: string): { carId: string; bestValidS: number | null; fastestS: number; date: string }[] {
  const byCar = new Map<string, LapMeta[]>();
  for (const lap of laps) if (lap.carId !== carId && lap.lapTime > 0 && isWholeLap(lap)) byCar.set(lap.carId, [...byCar.get(lap.carId) ?? [], lap]);
  return [...byCar].map(([otherId, driven]) => {
    const valid = fastestOf(driven.filter(isRecordLap));
    const fastest = fastestOf(driven)!;
    return { carId: otherId, bestValidS: valid?.lapTime ?? null, fastestS: fastest.lapTime, date: (valid ?? fastest).createdAt };
  }).sort((a, b) => (a.bestValidS ?? a.fastestS) - (b.bestValidS ?? b.fastestS)).slice(0, MAX_OTHER_CARS);
}

/** The driver's lap times with one car on one track, over every session. */
export function lapRecords(laps: readonly LapMeta[], liveSessionId: number): Omit<EngineerLapRecords, "otherCars"> {
  const full = laps.filter((lap) => lap.lapTime > 0 && isWholeLap(lap));
  const record = (lap: LapMeta | null): EngineerLapRecord | null => lap && {
    lapId: lap.id, timeS: lap.lapTime, valid: lap.isValid, classification: lap.classification, date: lap.createdAt, thisSession: lap.sessionId === liveSessionId,
  };
  const bySession = new Map<number, LapMeta[]>();
  for (const lap of full) bySession.set(lap.sessionId, [...bySession.get(lap.sessionId) ?? [], lap]);
  const sessions = [...bySession].sort(([a], [b]) => b - a);
  return {
    bestValid: record(fastestOf(full.filter(isRecordLap))),
    fastest: record(fastestOf(full)),
    fullLaps: full.length,
    sessionCount: sessions.length,
    sessions: sessions.slice(0, MAX_SESSIONS).map(([sessionId, driven]) => {
      const inOrder = driven.toSorted((a, b) => a.id - b.id);
      return {
        date: inOrder[0]!.createdAt, thisSession: sessionId === liveSessionId, bestValidS: fastestOf(driven.filter(isRecordLap))?.lapTime ?? null,
        laps: inOrder.slice(-MAX_LAPS_PER_SESSION).map(({ id, lapTime, isValid }) => ({ lapId: id, timeS: lapTime, valid: isValid })),
      };
    }),
  };
}

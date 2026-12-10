import type { LapSummary } from "@raceiq/backend-core/db/lap-read-queries";
import { fmCarSpecsCatalog } from "@raceiq/game-fm-2023-metadata/racing/cars/fm";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { TrackLap } from "../contracts/laps";

/** Forza class letter for a PI value. */
export function piClass(pi: number): string {
  if (pi >= 999) return "X";
  if (pi >= 901) return "P";
  if (pi >= 801) return "R";
  if (pi >= 701) return "S";
  if (pi >= 601) return "A";
  if (pi >= 501) return "B";
  if (pi >= 401) return "C";
  if (pi >= 301) return "D";
  return "E";
}

/** A stored lap as the track Laps table shows it. */
export function toTrackLap(lap: LapSummary): TrackLap {
  const pi = lap.pi ?? 0;
  return {
    processing: lap.processing,
    lapId: lap.lapId,
    lapNumber: lap.lapNumber,
    lapTime: lap.lapTime,
    carId: lap.carId,
    carName: tryGetServerGame(lap.gameId)?.getCarName(lap.carId) ?? resolveCarName(lap.carId, lap.gameId),
    carClass: pi > 0 ? piClass(pi) : "",
    pi,
    createdAt: lap.createdAt,
    sessionId: lap.sessionId,
    sectorTimes: lap.sectorTimes,
    nativeSectorTimes: lap.nativeSectorTimes,
    isValid: lap.isValid,
    classification: lap.classification,
    invalidReason: lap.invalidReason,
    division: lap.gameId === "fm-2023" ? fmCarSpecsCatalog.get(Number(lap.carId))?.division ?? null : null,
    notes: lap.notes,
    tyreCompound: lap.tyreCompound,
  };
}

import { getRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import { isGamePackReady } from "@raceiq/shared/platform/runtime/asset-packs";
import {
  RACING_LINE_GAMES,
  type LapRacingLineComparison,
  type PersonalRacingLine,
} from "@raceiq/shared/racing/tracks/racing-line-contract";
import { getLapById, getLapMetaById } from "../db/lap-read-queries";
import { lapSetHash, racingLineTrackKey, selectBasisLaps } from "./build";
import { compareLapToLine, type ReadyRacingLine } from "./compare";
import { readRacingLineSvg } from "./svg";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";
import { enqueueRacingLineBuild, isRacingLineBuildFailing } from "./worker";

const RETRY_AFTER_MS = 1500;

/** `status` is the HTTP status the route should answer with. */
export class RacingLineRequestError extends Error {
  readonly status: 404 | 409;
  constructor(status: 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

function supportsRacingLine(gameId: string): boolean {
  return (RACING_LINE_GAMES as readonly string[]).includes(gameId);
}

async function readCachedLine(filePath: string): Promise<PersonalRacingLine | null> {
  const line = await readRacingLineSvg(filePath);
  return line && line.status !== "computing" ? line : null;
}

export async function getPersonalRacingLine(gameId: GameId, trackId: string, carId: string, routeId?: string | null): Promise<PersonalRacingLine> {
  if (!supportsRacingLine(gameId)) return { status: "unavailable", reason: "unsupported-game" };
  const basis = await selectBasisLaps(gameId, trackId, carId, routeId);
  if (basis.laps.length === 0) return { status: "insufficient-data", reason: "too-few-laps" };
  const hash = lapSetHash(basis.laps, basis.scope);
  const cacheTrackId = racingLineTrackKey(trackId, routeId);
  const row = await getRacingLineCache(gameId, cacheTrackId, carId);
  if (row && row.lapSetHash === hash && row.algorithmVersion === RACING_LINE_ALGORITHM_VERSION) {
    const line = await readCachedLine(row.filePath);
    if (line) return line;
  }
  if (!isGamePackReady(gameId)) return { status: "unavailable", reason: "no-track-boundaries" };
  if (isRacingLineBuildFailing(gameId, trackId, carId, routeId)) throw new Error("Racing line build failed");
  enqueueRacingLineBuild(gameId, trackId, carId, routeId);
  return { status: "computing", retryAfterMs: RETRY_AFTER_MS };
}

async function loadLapMetaForComparison(lapId: number, gameId: GameId) {
  const lap = await getLapMetaById(lapId);
  if (!lap) throw new RacingLineRequestError(404, "Lap not found");
  if (lap.gameId !== gameId) throw new RacingLineRequestError(409, "Lap belongs to a different game");
  return lap;
}

async function compareLap(lapId: number, gameId: GameId, line: PersonalRacingLine): Promise<LapRacingLineComparison> {
  if (line.status !== "ready") return line;
  const lap = await getLapById(lapId);
  if (!lap) throw new RacingLineRequestError(404, "Lap not found");
  const comparison = compareLapToLine(line, { gameId, trackId: String(lap.trackId), telemetry: lap.telemetry });
  return { status: "ready", basisLapSetHash: line.basis.lapSetHash, ...comparison };
}

export async function compareLapToRacingLine(lapId: number, gameId: GameId): Promise<LapRacingLineComparison> {
  const lap = await loadLapMetaForComparison(lapId, gameId);
  return compareLap(lapId, gameId, await getPersonalRacingLine(gameId, String(lap.trackId), String(lap.carId), lap.freeRoamRun?.routeId));
}

/** The cached line of any status, or null when none is cached; never enqueues a build. */
async function loadCachedRacingLine(gameId: GameId, trackId: string, carId: string, routeId?: string | null): Promise<PersonalRacingLine | null> {
  const row = await getRacingLineCache(gameId, racingLineTrackKey(trackId, routeId), carId);
  return row && row.algorithmVersion === RACING_LINE_ALGORITHM_VERSION ? readCachedLine(row.filePath) : null;
}

export async function loadCachedReadyRacingLine(gameId: GameId, trackId: string, carId: string, routeId?: string | null): Promise<ReadyRacingLine | null> {
  if (!supportsRacingLine(gameId)) return null;
  const line = await loadCachedRacingLine(gameId, trackId, carId, routeId);
  return line?.status === "ready" ? line : null;
}

/** Compares against the cached line only; never enqueues a build. */
export async function compareLapToCachedRacingLine(lapId: number, gameId: GameId): Promise<LapRacingLineComparison> {
  const lap = await loadLapMetaForComparison(lapId, gameId);
  if (!supportsRacingLine(gameId)) return { status: "unavailable", reason: "unsupported-game" };
  const line = await loadCachedRacingLine(gameId, String(lap.trackId), String(lap.carId), lap.freeRoamRun?.routeId);
  return line ? compareLap(lapId, gameId, line) : { status: "computing", retryAfterMs: RETRY_AFTER_MS };
}

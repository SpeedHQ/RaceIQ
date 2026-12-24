import { Effect } from "effect";
import { getRacingLineCache, putRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PersonalRacingLine, RacingLineBasisScope } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { invalidateLapInsights } from "../lap-analysis/metrics-store";
import { log } from "../runtime/logger";
import { lapSetHash, racingLineTrackKey, selectBasisLaps } from "./build";
import { racingLineRelativePath, writeRacingLineSvg } from "./svg";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";

const FAILURE_COOLDOWN_MS = 30_000;
const BUILD_TIMEOUT_MS = 60_000;

/** Lap ids of the basis set and its hash; the runner loads and solves them off the main thread. */
export interface RacingLineBuildJob {
  gameId: GameId;
  trackId: string;
  routeId?: string;
  lapIds: number[];
  lapSetHash: string;
  basisScope: RacingLineBasisScope;
}

export type RacingLineBuildRunner = (job: RacingLineBuildJob) => Promise<PersonalRacingLine>;

let runBuild: RacingLineBuildRunner | undefined;

/** The server composes the runner because decoding laps needs every game's server adapter, which this package cannot import. */
export function setRacingLineBuildRunner(runner: RacingLineBuildRunner): void {
  runBuild = runner;
}

const queued = new Set<string>();
const failedAt = new Map<string, number>();
const buildWaiters = new Map<string, Set<() => void>>();
let tail: Promise<void> = Promise.resolve();

const jobKey = (gameId: string, trackId: string, carId: string, routeId?: string | null) => JSON.stringify([gameId, trackId, carId, routeId ?? null]);

function build(job: RacingLineBuildJob): Promise<PersonalRacingLine> {
  const runner = runBuild;
  if (!runner) return Promise.reject(new Error("Racing line build runner is not configured"));
  return Effect.runPromise(Effect.tryPromise(() => runner(job)).pipe(
    Effect.timeoutOrElse({ duration: BUILD_TIMEOUT_MS, orElse: () => Effect.fail(new Error(`Racing line build timed out after ${BUILD_TIMEOUT_MS} ms`)) }),
  ));
}

async function runJob(key: string, gameId: GameId, trackId: string, carId: string, routeId?: string | null): Promise<void> {
  try {
    const basis = await selectBasisLaps(gameId, trackId, carId, routeId);
    const hash = lapSetHash(basis.laps, basis.scope);
    const payload = await build({ gameId, trackId, ...(routeId ? { routeId } : {}), lapIds: basis.laps.map((lap) => lap.id), lapSetHash: hash, basisScope: basis.scope });
    const cacheTrackId = racingLineTrackKey(trackId, routeId);
    const previous = await getRacingLineCache(gameId, cacheTrackId, carId);
    const filePath = racingLineRelativePath(gameId, cacheTrackId, carId);
    await writeRacingLineSvg(filePath, payload);
    await putRacingLineCache(
      {
        gameId,
        trackId: cacheTrackId,
        carId,
        lapSetHash: hash,
        algorithmVersion: RACING_LINE_ALGORITHM_VERSION,
        filePath,
        computedAt: new Date().toISOString(),
      },
      payload.status === "ready" ? payload.basis.lapIds : [],
    );
    if (payload.status === "ready" && (previous?.lapSetHash !== hash || previous.algorithmVersion !== RACING_LINE_ALGORITHM_VERSION)) {
      await invalidateLapInsights(gameId, trackId, carId);
    }
    failedAt.delete(key);
  } catch (error) {
    failedAt.set(key, Date.now());
    log.error({ err: error, gameId, trackId, carId }, "racing line build failed");
  } finally {
    queued.delete(key);
    const waiters = buildWaiters.get(key);
    if (waiters) {
      buildWaiters.delete(key);
      for (const resolve of waiters) resolve();
    }
  }
}

export function waitForRacingLineBuild(gameId: GameId, trackId: string, carId: string, routeId?: string | null): Promise<void> {
  const key = jobKey(gameId, trackId, carId, routeId);
  if (!queued.has(key)) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const waiters = buildWaiters.get(key) ?? new Set<() => void>();
  waiters.add(resolve);
  buildWaiters.set(key, waiters);
  return promise;
}

export function isRacingLineBuildFailing(gameId: string, trackId: string, carId: string, routeId?: string | null): boolean {
  const failed = failedAt.get(jobKey(gameId, trackId, carId, routeId));
  return failed !== undefined && Date.now() - failed < FAILURE_COOLDOWN_MS;
}

/** Queues one build per key; jobs run one at a time and repeat requests while one is pending are ignored. */
export function enqueueRacingLineBuild(gameId: GameId, trackId: string, carId: string, routeId?: string | null): void {
  const key = jobKey(gameId, trackId, carId, routeId);
  if (queued.has(key)) return;
  const failed = failedAt.get(key);
  if (failed !== undefined && Date.now() - failed < FAILURE_COOLDOWN_MS) return;
  queued.add(key);
  tail = tail.then(() => runJob(key, gameId, trackId, carId, routeId));
}

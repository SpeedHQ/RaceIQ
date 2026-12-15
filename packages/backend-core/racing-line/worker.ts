import { Effect } from "effect";
import { getRacingLineCache, putRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PersonalRacingLine, RacingLineBasisScope } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { invalidateLapInsights } from "../lap-analysis/metrics-store";
import { log } from "../runtime/logger";
import { lapSetHash, selectBasisLaps } from "./build";
import { racingLineRelativePath, writeRacingLineSvg } from "./svg";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";

const FAILURE_COOLDOWN_MS = 30_000;
const BUILD_TIMEOUT_MS = 60_000;

/** Lap ids of the basis set and its hash; the runner loads and solves them off the main thread. */
export interface RacingLineBuildJob {
  gameId: GameId;
  trackId: string;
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
let tail: Promise<void> = Promise.resolve();

const jobKey = (gameId: string, trackId: string, carId: string) => JSON.stringify([gameId, trackId, carId]);

function build(job: RacingLineBuildJob): Promise<PersonalRacingLine> {
  const runner = runBuild;
  if (!runner) return Promise.reject(new Error("Racing line build runner is not configured"));
  return Effect.runPromise(Effect.tryPromise(() => runner(job)).pipe(
    Effect.timeoutOrElse({ duration: BUILD_TIMEOUT_MS, orElse: () => Effect.fail(new Error(`Racing line build timed out after ${BUILD_TIMEOUT_MS} ms`)) }),
  ));
}

async function runJob(key: string, gameId: GameId, trackId: string, carId: string): Promise<void> {
  try {
    const basis = await selectBasisLaps(gameId, trackId, carId);
    const hash = lapSetHash(basis.laps, basis.scope);
    const payload = await build({ gameId, trackId, lapIds: basis.laps.map((lap) => lap.id), lapSetHash: hash, basisScope: basis.scope });
    const previous = await getRacingLineCache(gameId, trackId, carId);
    const filePath = racingLineRelativePath(gameId, trackId, carId);
    await writeRacingLineSvg(filePath, payload);
    await putRacingLineCache(
      {
        gameId,
        trackId,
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
  }
}

export function isRacingLineBuildFailing(gameId: string, trackId: string, carId: string): boolean {
  const failed = failedAt.get(jobKey(gameId, trackId, carId));
  return failed !== undefined && Date.now() - failed < FAILURE_COOLDOWN_MS;
}

/** Queues one build per key; jobs run one at a time and repeat requests while one is pending are ignored. */
export function enqueueRacingLineBuild(gameId: GameId, trackId: string, carId: string): void {
  const key = jobKey(gameId, trackId, carId);
  if (queued.has(key)) return;
  const failed = failedAt.get(key);
  if (failed !== undefined && Date.now() - failed < FAILURE_COOLDOWN_MS) return;
  queued.add(key);
  tail = tail.then(() => runJob(key, gameId, trackId, carId));
}

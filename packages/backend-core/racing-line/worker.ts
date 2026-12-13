import { Worker } from "node:worker_threads";
import { getRacingLineCache, putRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { invalidateLapInsights } from "../lap-analysis/metrics-store";
import { log } from "../runtime/logger";
import { lapSetHash, loadRacingLineBuildInput, selectBasisLaps } from "./build";
import type { RacingLineBuildInput } from "./build-worker";
import { racingLineRelativePath, writeRacingLineSvg } from "./svg";
import { RACING_LINE_ALGORITHM_VERSION } from "./version";

const FAILURE_COOLDOWN_MS = 30_000;
const WORKER_TIMEOUT_MS = 60_000;

type WorkerReply = { result: PersonalRacingLine } | { error: string };

const queued = new Set<string>();
const failedAt = new Map<string, number>();
let tail: Promise<void> = Promise.resolve();

const jobKey = (gameId: string, trackId: string, carId: string) => JSON.stringify([gameId, trackId, carId]);

function solveInWorker(input: RacingLineBuildInput): Promise<PersonalRacingLine> {
  return new Promise((resolve, reject) => {
    // Bun resolves embedded entrypoint names directly; file URLs fail on compiled Windows builds.
    const current = new Worker(IS_COMPILED ? "./packages/backend-core/racing-line/build-worker.ts" : new URL("./build-worker", import.meta.url));
    let settled = false;
    const timer = setTimeout(() => finish(() => reject(new Error(`Racing line worker timed out after ${WORKER_TIMEOUT_MS} ms`))), WORKER_TIMEOUT_MS);
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void current.terminate();
      settle();
    };
    current.on("message", (reply: WorkerReply) => {
      finish(() => ("error" in reply ? reject(new Error(reply.error)) : resolve(reply.result)));
    });
    current.on("error", (error) => finish(() => reject(error instanceof Error ? error : new Error(String(error)))));
    current.on("exit", (code) => finish(() => reject(new Error(`Racing line worker exited (${code})`))));
    current.postMessage(input);
  });
}

async function runJob(key: string, gameId: GameId, trackId: string, carId: string): Promise<void> {
  try {
    const basis = await selectBasisLaps(gameId, trackId, carId);
    const hash = lapSetHash(basis);
    const prepared = await loadRacingLineBuildInput(gameId, trackId, basis, hash);
    const payload = "status" in prepared ? prepared : await solveInWorker(prepared);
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

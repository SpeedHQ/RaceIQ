import { rm } from "node:fs/promises";
import { Cause, Data, Effect, Exit, Fiber, Semaphore } from "effect";
import { logger } from "@raceiq/backend-core/runtime/logger";
import { isSessionActive } from "@raceiq/backend-core/session-capture/session-activity";
import type { GameId } from "@raceiq/shared/games/ids";
import type { CornerBuildState, DriverCornerBuildStatus } from "@raceiq/shared/racing/driver-profile/corners";
import { WorkerJobError } from "@raceiq/worker-pool/job";
import { CornerAnalyticsUnavailable, type CornerAnalytics } from "./duckdb-client";
import type { CornerFrameColumns } from "./frames";
import type { CornerSessionRequest } from "./session-job";
import { isCurrentCornerSession, loadCornerSessions, type CornerSession } from "./sessions";
import { findCornerExport, pruneCornerStore, publishCornerExport, temporaryCornerExport, writeEmptyCornerExport } from "./store";

const LAPS_PER_JOB = 10;

type CornerBuildMode = "missing" | "rebuild";
export type CornerSessionRunner = (request: CornerSessionRequest, signal: AbortSignal) => Promise<CornerFrameColumns | null>;

class RecordingStarted extends Data.TaggedError("RecordingStarted") {}

interface GameBuild {
  state: Exclude<CornerBuildState, "unavailable">;
  run: DriverCornerBuildStatus["run"];
  /** Counted once when the build starts, then kept up to date by it. */
  eligibleSessions: number;
  builtSessions: number;
  /** Settles when the counts above are known. */
  prepared: Promise<void>;
  fiber: Fiber.Fiber<void> | null;
}

const attempt = <A>(run: (signal: AbortSignal) => Promise<A>) => Effect.tryPromise({ try: run, catch: (cause) => cause });
const isRecordingError = (error: unknown) => error instanceof RecordingStarted || (error instanceof WorkerJobError && error.reason === "recording");
const checkRecording = Effect.suspend(() => (isSessionActive() ? Effect.fail(new RecordingStarted()) : Effect.void));

function lapBatches(lapIds: readonly number[]): number[][] {
  return Array.from({ length: Math.ceil(lapIds.length / LAPS_PER_JOB) }, (_, index) => lapIds.slice(index * LAPS_PER_JOB, (index + 1) * LAPS_PER_JOB));
}

/** False when the build could not start because DuckDB cannot load. */
function isPrepared({ prepared }: GameBuild): Promise<boolean> {
  return prepared.then(() => true, (error: unknown) => {
    if (error instanceof CornerAnalyticsUnavailable) return false;
    throw error;
  });
}

async function currentExports(sessions: readonly CornerSession[]): Promise<Set<number>> {
  const found = await Promise.all(sessions.map(findCornerExport));
  return new Set(sessions.filter((_, index) => found[index]).map(({ sessionId }) => sessionId));
}

interface CornerBuildOptions {
  analytics: CornerAnalytics;
  /** Held while store files are read, replaced or deleted. */
  files: Semaphore.Semaphore;
  runSession: CornerSessionRunner;
}

export function createCornerBuilds({ analytics, files, runSession }: CornerBuildOptions) {
  const builds = new Map<GameId, GameBuild>();
  /** One export at a time in the process, whatever the game. */
  const exports = Semaphore.makeUnsafe(1);
  let stopped = false;

  /** False when the session changed while it was exported; it stays waiting for the next build. */
  const publish = (session: CornerSession, temporary: string, kind: "parquet" | "empty") => files.withPermit(attempt(async () => {
    if (!await isCurrentCornerSession(session)) return false;
    await publishCornerExport(session, temporary, kind);
    return true;
  }));

  const writeSession = (session: CornerSession, temporary: string) => analytics.withExport((writer) => Effect.gen(function* () {
    let rows = 0;
    for (const lapIds of lapBatches(session.lapIds)) {
      yield* checkRecording;
      const frames = yield* attempt((signal) => runSession({ gameId: session.gameId, trackId: session.trackId, lapIds }, signal));
      if (!frames) continue;
      rows += frames.rows;
      yield* writer.append(frames);
    }
    yield* rows > 0 ? writer.write(temporary) : attempt(() => writeEmptyCornerExport(temporary));
    return yield* publish(session, temporary, rows > 0 ? "parquet" : "empty");
  }));

  const exportSession = (session: CornerSession) => Effect.acquireUseRelease(
    attempt(() => temporaryCornerExport(session)),
    (temporary) => writeSession(session, temporary),
    // A leftover is never read, and the next build deletes it.
    (temporary) => Effect.ignore(attempt(() => rm(temporary, { force: true }))),
  );

  const runBuild = (build: GameBuild, sessions: readonly CornerSession[], current: ReadonlySet<number>) => Effect.forEach(sessions, (session) => exports.withPermit(
    exportSession(session).pipe(
      Effect.tap((published) => Effect.sync(() => { if (published && !current.has(session.sessionId)) build.builtSessions++; })),
      Effect.catch((error) => isRecordingError(error) ? Effect.fail(error) : Effect.sync(() => {
        build.run.failed++;
        logger.warn({ err: error, sessionId: session.sessionId }, "Corner export failed");
      })),
      Effect.andThen(Effect.sync(() => { build.run.done++; })),
    ),
  ), { discard: true });

  function finish(build: GameBuild, exit: Exit.Exit<void, unknown>): void {
    build.fiber = null;
    if (Exit.isSuccess(exit)) {
      build.state = build.run.failed > 0 ? "failed" : "idle";
    } else if (Cause.hasInterrupts(exit.cause)) {
      build.state = "idle";
    } else if (isRecordingError(Cause.squash(exit.cause))) {
      build.state = "paused";
    } else {
      build.run.failed++;
      build.state = "failed";
      logger.error({ err: Cause.squash(exit.cause) }, "Corner build stopped");
    }
  }

  async function begin(gameId: GameId, mode: CornerBuildMode, build: GameBuild): Promise<void> {
    await Effect.runPromise(analytics.open);
    const sessions = await loadCornerSessions(gameId);
    await Effect.runPromise(files.withPermit(attempt(() => pruneCornerStore(gameId, sessions))));
    const current = await currentExports(sessions);
    const waiting = mode === "rebuild" ? sessions : sessions.filter(({ sessionId }) => !current.has(sessionId));
    build.eligibleSessions = sessions.length;
    build.builtSessions = current.size;
    build.run.total = waiting.length;
    if (stopped) return;
    build.fiber = Effect.runFork(runBuild(build, waiting, current).pipe(
      Effect.onExit((exit) => Effect.sync(() => finish(build, exit))),
      Effect.exit,
      Effect.asVoid,
    ));
  }

  const buildStatus = ({ state, eligibleSessions, builtSessions, run }: GameBuild): DriverCornerBuildStatus => ({ state, eligibleSessions, builtSessions, run: { ...run } });

  async function status(gameId: GameId): Promise<DriverCornerBuildStatus> {
    const running = builds.get(gameId);
    if (running?.state === "building" && await isPrepared(running)) return buildStatus(running);
    const sessions = await loadCornerSessions(gameId);
    const build = builds.get(gameId);
    return {
      state: analytics.unavailable() ? "unavailable" : build?.state ?? "idle",
      eligibleSessions: sessions.length,
      builtSessions: (await currentExports(sessions)).size,
      run: build ? { ...build.run } : { done: 0, total: 0, failed: 0 },
    };
  }

  /** Returns once the work is counted, not once it is done. A game that is already building keeps its build. */
  async function start(gameId: GameId, mode: CornerBuildMode): Promise<DriverCornerBuildStatus> {
    const previous = builds.get(gameId);
    if (previous?.state === "building") {
      await previous.prepared;
      return buildStatus(previous);
    }
    const build: GameBuild = { state: "building", run: { done: 0, total: 0, failed: 0 }, eligibleSessions: 0, builtSessions: 0, prepared: Promise.resolve(), fiber: null };
    builds.set(gameId, build);
    build.prepared = begin(gameId, mode, build);
    try {
      await build.prepared;
    } catch (error) {
      if (previous) builds.set(gameId, previous);
      else builds.delete(gameId);
      throw error;
    }
    return buildStatus(build);
  }

  async function stop(): Promise<void> {
    stopped = true;
    const running = [...builds.values()].flatMap(({ fiber }) => fiber ?? []);
    await Effect.runPromise(Effect.forEach(running, Fiber.interrupt, { concurrency: "unbounded", discard: true }));
  }

  return { status, start, stop };
}

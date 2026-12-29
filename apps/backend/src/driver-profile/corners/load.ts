import { createHash } from "node:crypto";
import { Effect, type Semaphore } from "effect";
import { getDriverCornerLaps } from "@raceiq/backend-core/db/driver-profile-queries";
import { driverOverviewWindows, instantMs } from "@raceiq/backend-core/driver-profile/overview";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DriverCornerAnalysis } from "@raceiq/shared/racing/driver-profile/corners";
import { buildCornerAnalysis, NO_CORNER_RESULT } from "./analysis";
import type { CornerAnalytics } from "./duckdb-client";
import type { CornerQueryLap, CornerQueryResult } from "./query-sql";
import { cornerSessions, isEligibleCornerLap, type CornerLapRow } from "./sessions";
import { findCornerExport, removeCornerExport } from "./store";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Eligible laps recorded before `now`, each with the window it counts in. */
function queryLaps(rows: readonly CornerLapRow[], now: Date): CornerQueryLap[] {
  const windows = driverOverviewWindows(now);
  const currentFrom = Date.parse(windows.current.from);
  const previousFrom = Date.parse(windows.previous.from);
  return rows.filter(isEligibleCornerLap).flatMap(({ id, sessionId, carId, trackId, createdAt }) => {
    const at = instantMs(createdAt);
    if (!(at < now.getTime())) return [];
    const olderWindow = at >= previousFrom ? "previous" : "older";
    return [{ lapId: id, sessionId, carId, trackId, window: at >= currentFrom ? "current" : olderWindow, day: at / DAY_MS }];
  });
}

const attempt = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: (cause) => cause });

async function finishedExports(gameId: GameId): Promise<{ rows: CornerLapRow[]; paths: string[] }> {
  const rows = await getDriverCornerLaps(gameId);
  const exports = await Promise.all((await cornerSessions(gameId, rows)).map(findCornerExport));
  return { rows, paths: exports.flatMap((found) => found?.path ?? []) };
}

export function createCornerQuery(analytics: CornerAnalytics, files: Semaphore.Semaphore) {
  const cache = new Map<GameId, { key: string; analysis: DriverCornerAnalysis }>();

  /** Drops unreadable files from the store and answers from the rest. Each round removes at least one file. */
  const queryReadable = (paths: readonly string[], laps: readonly CornerQueryLap[]): Effect.Effect<CornerQueryResult, unknown> => {
    if (paths.length === 0 || laps.length === 0) return Effect.succeed(NO_CORNER_RESULT);
    return Effect.flatMap(analytics.query(paths, laps), (reply) => {
      if (reply.type === "result") return Effect.succeed(reply.result);
      const damaged = new Set(reply.files);
      return attempt(() => Promise.all(reply.files.map(removeCornerExport))).pipe(
        Effect.andThen(queryReadable(paths.filter((path) => !damaged.has(path)), laps)),
      );
    });
  };

  /** Reads finished exports only: no telemetry, no model, no build. */
  return ({ gameId, now = new Date() }: { gameId: GameId; now?: Date }): Promise<DriverCornerAnalysis> => {
    const unavailable = analytics.unavailable();
    if (unavailable) return Promise.reject(unavailable);
    return Effect.runPromise(files.withPermit(Effect.gen(function* () {
      const { rows, paths } = yield* attempt(() => finishedExports(gameId));
      const laps = queryLaps(rows, now);
      const key = createHash("sha256").update(JSON.stringify([Math.floor(now.getTime() / HOUR_MS), paths, laps])).digest("hex");
      const cached = cache.get(gameId);
      if (cached?.key === key) return cached.analysis;
      const result = yield* queryReadable(paths, laps);
      const analysis = buildCornerAnalysis({ gameId, now, eligibleLaps: laps.filter((lap) => lap.window === "current").length, result });
      cache.set(gameId, { key, analysis });
      return analysis;
    })));
  };
}

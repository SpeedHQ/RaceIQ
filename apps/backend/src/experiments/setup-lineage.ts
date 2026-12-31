/** Active setup lineage and experiment-context resolution. */
import type { GameId } from "@raceiq/shared/games/ids";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getLapsForExperiment } from "@raceiq/backend-core/db/experiment-lap-queries";
import { getExperiment } from "@raceiq/db/experiment-queries";
import { listExperimentVersions, updateExperimentVersionSetupSnapshot } from "@raceiq/db/experiment-version-queries";
import { resolveLapF1Setup } from "@raceiq/assistant/ai/f1-setup-identity";
import type { AccGameId } from "@raceiq/setups/server";
import { resolveGuardedSetupFile } from "../setups/file-guard";

export type ExperimentGameId = AccGameId | "f1-2025";

/** ACC, AC-EVO, and LMU write a real setup file the user loads from the setup menu. */
export function gameHasSetupFile(gameId: ExperimentGameId): boolean {
  return gameId === "acc" || gameId === "ac-evo" || gameId === "lmu";
}

/**
 * Walk up the version tree from `versionId` to the nearest ancestor that
 * actually carries a setup. Drill nodes have neither a path nor snapshot and
 * must not reset the car to the experiment base. Cycle-guarded because
 * `parentVersionId` has no FK and is set by several call sites.
 */
export function nearestSetupAncestor<
  T extends {
    id: number;
    parentVersionId: number | null;
    setupPath: string | null;
    setupSnapshot: string | null;
  },
>(versions: T[], versionId: number | null): T | null {
  const byId = new Map(versions.map((version) => [version.id, version]));
  const seen = new Set<number>();
  let cursor = versionId != null ? (byId.get(versionId) ?? null) : null;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    if (cursor.setupPath != null || cursor.setupSnapshot != null) return cursor;
    cursor = cursor.parentVersionId != null ? (byId.get(cursor.parentVersionId) ?? null) : null;
  }
  return null;
}

/** Resolve setup path in force at a version, walking past drill nodes. */
export async function resolveSetupPathForVersion(
  experimentId: number,
  versionId: number | null,
): Promise<string | null> {
  const [session, versions] = await Promise.all([
    getExperiment(experimentId),
    listExperimentVersions(experimentId),
  ]);
  const ancestor = nearestSetupAncestor(versions, versionId);
  return ancestor?.setupPath ?? session?.baseSetupPath ?? null;
}

export type ActiveExperimentContext =
  | {
      ok: true;
      gameId: ExperimentGameId;
      session: NonNullable<Awaited<ReturnType<typeof getExperiment>>>;
      tests: Awaited<ReturnType<typeof listExperimentVersions>>;
      activeTest: Awaited<ReturnType<typeof listExperimentVersions>>[number] | null;
      /** ACC and AC-EVO only — null for F1 and LMU. */
      baseDir: string | null;
      /** Absolute path, or relative to the Settings folder for LMU; null for F1 (no on-disk setup). */
      realPath: string | null;
      setup: any;
    }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string };

/** Resolve session, history, checked-out version, and active setup in one call. */
export async function loadActiveExperimentContext(
  sessionId: number,
  opts?: { versionId: number | null; lapIds?: readonly number[] },
): Promise<ActiveExperimentContext> {
  const session = await getExperiment(sessionId);
  if (!session) return { ok: false, status: 404, error: "Tuning session not found" };

  const gameId = session.gameId as GameId;
  if (gameId !== "acc" && gameId !== "ac-evo" && gameId !== "lmu" && gameId !== "f1-2025") {
    return { ok: false, status: 400, error: "The setup engineer only supports ACC, AC-EVO, LMU and F1 2025" };
  }

  const tests = await listExperimentVersions(sessionId);
  const activeTest = opts
    ? (opts.versionId == null ? null : (tests.find((test) => test.id === opts.versionId) ?? null))
    : (session.headVersionId != null
      ? (tests.find((test) => test.id === session.headVersionId) ?? (tests.length ? tests[tests.length - 1]! : null))
      : (tests.length ? tests[tests.length - 1]! : null));
  const setupAncestor = nearestSetupAncestor(tests, activeTest?.id ?? null);

  if (gameId === "f1-2025") {
    let setupSnapshot = setupAncestor?.setupSnapshot ?? null;
    if (!setupSnapshot && (activeTest || opts)) {
      setupSnapshot = await captureF1SetupFromLaps(sessionId, opts ? (opts.lapIds ?? []) : undefined);
      // Only unpinned callers backfill; chat prerequisite reads have no side effects.
      const backfillTarget = setupAncestor ?? (activeTest?.kind !== "drill" ? activeTest : null);
      if (!opts && setupSnapshot && backfillTarget) {
        await updateExperimentVersionSetupSnapshot(backfillTarget.id, setupSnapshot);
      }
    }
    if (!setupSnapshot) {
      return {
        ok: false,
        status: 400,
        error: "No base setup captured yet — drive a lap or capture the current setup first.",
      };
    }
    let setup: any;
    try {
      setup = JSON.parse(setupSnapshot);
    } catch {
      return { ok: false, status: 500, error: "Stored F1 setup snapshot is corrupt JSON." };
    }
    return { ok: true, gameId, session, tests, activeTest, baseDir: null, realPath: null, setup };
  }

  const setupPath = setupAncestor?.setupPath ?? session.baseSetupPath ?? null;
  if (!setupPath) {
    return { ok: false, status: 400, error: "No base setup on this session — create it from a saved setup first." };
  }
  const guarded = await resolveGuardedSetupFile(gameId, setupPath);
  if (!guarded.ok) return { ok: false, status: guarded.status, error: guarded.error };
  return {
    ok: true,
    gameId,
    session,
    tests,
    activeTest,
    baseDir: guarded.baseDir,
    realPath: guarded.realPath,
    setup: guarded.setup,
  };
}

/** Scan only allowed F1 laps for a setup snapshot, serialized for storage. */
export async function captureF1SetupFromLaps(
  experimentId: number,
  allowedLapIds?: readonly number[],
): Promise<string | null> {
  const allowed = allowedLapIds == null ? null : new Set(allowedLapIds);
  if (allowed?.size === 0) return null;
  const sessionLaps = await getLapsForExperiment(experimentId);
  for (const meta of sessionLaps) {
    if (allowed && !allowed.has(meta.id)) continue;
    const lap = await getLapById(meta.id);
    if (!lap) continue;
    const setup = resolveLapF1Setup({ carSetup: lap.carSetup, telemetry: lap.telemetry });
    if (setup) return JSON.stringify(setup);
  }
  return null;
}

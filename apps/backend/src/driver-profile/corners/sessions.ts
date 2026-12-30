import { createHash } from "node:crypto";
import { getDriverCornerLaps } from "@raceiq/backend-core/db/driver-profile-queries";
import { getCorners } from "@raceiq/backend-core/db/track-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { readLapCaptures } from "../../lap-captures";
import { resolveLapSegments } from "../../tracks/corner-resolution";
import { CORNER_SCHEMA_VERSION, type CornerExportKey } from "./store";

const SQLITE_LIST_LIMIT = 500;

export type CornerLapRow = Awaited<ReturnType<typeof getDriverCornerLaps>>[number];

/** A session with at least one eligible lap and a readable recording. */
export interface CornerSession extends CornerExportKey {
  /** Driver-owned laps with a readable recording, whatever their validity. */
  readonly lapIds: readonly number[];
}

export function isEligibleCornerLap(lap: CornerLapRow): boolean {
  return lap.isValid && isPaceLap(lap.classification) && Number.isFinite(lap.lapTime) && lap.lapTime > 0;
}

async function recordings(lapIds: readonly number[]): Promise<Map<number, string>> {
  const readable = new Map<number, string>();
  for (let start = 0; start < lapIds.length; start += SQLITE_LIST_LIMIT) {
    const captures = await readLapCaptures(lapIds.slice(start, start + SQLITE_LIST_LIMIT));
    for (const [lapId, { recording }] of captures) if (recording) readable.set(lapId, recording);
  }
  return readable;
}

/** Everything that decides which turns the track has, as text. */
async function cornerContent(trackId: string, gameId: GameId): Promise<string> {
  const segments = (await resolveLapSegments(trackId, gameId)).filter(({ type }) => type === "corner");
  const manual = await getCorners(trackId, gameId, { manualOnly: true });
  return JSON.stringify([segments, manual]);
}

/** Groups laps into exportable sessions. The fingerprint changes with the session's recording, set of laps or turns, not with lap validity. */
export async function cornerSessions(gameId: GameId, laps: readonly CornerLapRow[]): Promise<CornerSession[]> {
  const withEligible = new Set(laps.filter(isEligibleCornerLap).map((lap) => lap.sessionId));
  const candidates = laps.filter((lap) => withEligible.has(lap.sessionId));
  const identities = await recordings(candidates.map((lap) => lap.id));
  const bySession = new Map<number, CornerLapRow[]>();
  for (const lap of candidates) {
    if (!identities.has(lap.id)) continue;
    const session = bySession.get(lap.sessionId);
    if (session) session.push(lap);
    else bySession.set(lap.sessionId, [lap]);
  }
  const corners = new Map<string, string>();
  const sessions: CornerSession[] = [];
  for (const [sessionId, sessionLaps] of bySession) {
    if (!sessionLaps.some(isEligibleCornerLap)) continue;
    const { trackId } = sessionLaps[0]!;
    let content = corners.get(trackId);
    if (content === undefined) corners.set(trackId, content = await cornerContent(trackId, gameId));
    const lapIds = sessionLaps.map((lap) => lap.id);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([CORNER_SCHEMA_VERSION, gameId, trackId, lapIds.map((id) => identities.get(id)), content]))
      .digest("hex");
    sessions.push({ gameId, sessionId, trackId, lapIds, fingerprint });
  }
  return sessions;
}

export async function loadCornerSessions(gameId: GameId): Promise<CornerSession[]> {
  return cornerSessions(gameId, await getDriverCornerLaps(gameId));
}

/** Whether the session still has exactly the content the export was made from. */
export async function isCurrentCornerSession({ gameId, sessionId, fingerprint }: CornerSession): Promise<boolean> {
  const [session] = await cornerSessions(gameId, await getDriverCornerLaps(gameId, sessionId));
  return session?.fingerprint === fingerprint;
}

import type { RequestContext } from "@mastra/core/request-context";
import { isCurrentRunLap, toGameLap } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { allowReferenceLap, bindLapNumbers, bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import type { EngineerBestLaps, EngineerSavedLap } from "@raceiq/assistant/mastra/tools/race-engineer-live";
import { bindSegmentGaps } from "@raceiq/assistant/mastra/tools/segment-gaps";
import { lapRecords } from "@raceiq/backend-core/live-strategy/lap-records";
import { getLapById, getLapMetaForProfileScope, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { isDrivenPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { bindCornerCoaching } from "../ai/corner-coaching";
import { resolveLapSegments } from "../tracks/corner-resolution";

const LIVE_LAPS_KEY = "raceiq.live-session-laps";
/** The saved laps of the live session, newest first. */
export const liveSessionLaps = (context: { get(key: string): unknown } | undefined): LapMeta[] => context?.get(LIVE_LAPS_KEY) as LapMeta[] | undefined ?? [];

/** Keeps the prompt short in long races; older laps stay reachable through list_session_laps. */
const LISTED_LAPS = 30;

/** Lets the lap chat tools read the saved laps of the live session since its last restart, numbered as the game counts them, and returns the newest ones. */
export async function bindSessionLaps(context: RequestContext, session: { gameId: GameId; sessionId: number; trackId?: string }, question: string, lapNumberOffset: number): Promise<EngineerSavedLap[]> {
  const laps = (await getSessionLaps(session.gameId, session.sessionId))
    .filter(({ lapNumber }) => isCurrentRunLap(lapNumber, lapNumberOffset))
    .map((lap) => ({ ...lap, lapNumber: toGameLap(lap.lapNumber, lapNumberOffset) }))
    .sort((a, b) => a.lapNumber - b.lapNumber);
  const current = laps.findLast((lap) => lap.lapTime > 0 && isDrivenPaceLap(lap)) ?? laps.at(-1);
  context.set("gameId", session.gameId);
  context.set(LIVE_LAPS_KEY, laps.toReversed());
  if (!current) {
    bindLapScope(context, [], session.gameId, session.trackId);
    return [];
  }
  bindLapScope(context, [current.id], session.gameId, current.trackId);
  for (const { id } of laps) if (id !== current.id) allowReferenceLap(context, id);
  bindLapNumbers(context, laps);
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: question }]);
  bindSegmentGaps(context, () => getLapById(current.id), resolveLapSegments);
  bindCornerCoaching(context, { branchLaps: laps });
  return laps.slice(-LISTED_LAPS).map(({ id, lapNumber, lapTime, isValid }) => ({ lapId: id, lap: lapNumber, timeS: lapTime, valid: isValid }));
}

/** Lets the lap tools read the laps of earlier sessions with the same car and track, and returns the best times. Call it after `bindSessionLaps`. */
export async function bindEarlierLaps(context: RequestContext, { gameId, sessionId, carId, trackId }: { gameId: GameId; sessionId: number; carId: string; trackId: string }): Promise<EngineerBestLaps> {
  const laps = await getLapMetaForProfileScope(gameId, carId, trackId);
  for (const lap of laps) if (lap.sessionId !== sessionId) allowReferenceLap(context, lap.id);
  const { bestValid, fastest } = lapRecords(laps, sessionId);
  return { bestValid, fastest };
}

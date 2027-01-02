import type { RequestContext } from "@mastra/core/request-context";
import { isCurrentRunLap } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { allowReferenceLap, bindLapNumbers, bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import type { EngineerSavedLap } from "@raceiq/assistant/mastra/tools/race-engineer-live";
import { bindSegmentGaps } from "@raceiq/assistant/mastra/tools/segment-gaps";
import { getLapById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { isDrivenPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import { bindCornerCoaching } from "../ai/corner-coaching";
import { resolveLapSegments } from "../tracks/corner-resolution";

/** Keeps the prompt short in long races; older laps stay reachable through list_session_laps. */
const LISTED_LAPS = 30;

/** Lets the lap chat tools read the saved laps of the live session since its last restart, numbered as the game counts them, and returns the newest ones. */
export async function bindSessionLaps(context: RequestContext, session: { gameId: GameId; sessionId: number }, question: string, lapNumberOffset: number): Promise<EngineerSavedLap[]> {
  const laps = (await getSessionLaps(session.gameId, session.sessionId))
    .filter(({ lapNumber }) => isCurrentRunLap(lapNumber, lapNumberOffset))
    .map((lap) => ({ ...lap, lapNumber: lap.lapNumber - lapNumberOffset }))
    .sort((a, b) => a.lapNumber - b.lapNumber);
  const current = laps.findLast((lap) => lap.lapTime > 0 && isDrivenPaceLap(lap)) ?? laps.at(-1);
  if (!current) return [];
  bindLapScope(context, [current.id], session.gameId, current.trackId);
  for (const { id } of laps) if (id !== current.id) allowReferenceLap(context, id);
  bindLapNumbers(context, laps);
  context.set("gameId", session.gameId);
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: question }]);
  bindSegmentGaps(context, () => getLapById(current.id), resolveLapSegments);
  bindCornerCoaching(context, { branchLaps: laps });
  return laps.slice(-LISTED_LAPS).map(({ id, lapNumber, lapTime, isValid }) => ({ lapId: id, lap: lapNumber, timeS: lapTime, valid: isValid }));
}

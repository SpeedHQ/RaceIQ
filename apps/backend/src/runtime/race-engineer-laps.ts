import type { RequestContext } from "@mastra/core/request-context";
import { CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { allowReferenceLap, bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import type { EngineerSavedLap } from "@raceiq/assistant/mastra/tools/race-engineer-live";
import { bindSegmentGaps } from "@raceiq/assistant/mastra/tools/segment-gaps";
import { getLapById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { isCoachingPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import { bindCornerCoaching } from "../ai/corner-coaching";
import { resolveLapSegments } from "../tracks/corner-resolution";

/** Keeps the prompt short in long races; older laps stay reachable through list_session_laps. */
const LISTED_LAPS = 30;

/** Lets the lap chat tools read the saved laps of the live session, and returns the newest ones. */
export async function bindSessionLaps(context: RequestContext, session: { gameId: GameId; sessionId: number }, question: string): Promise<EngineerSavedLap[]> {
  const laps = (await getSessionLaps(session.gameId, session.sessionId)).sort((a, b) => a.lapNumber - b.lapNumber);
  const current = laps.findLast(isCoachingPaceLap) ?? laps.at(-1);
  if (!current) return [];
  bindLapScope(context, [current.id], session.gameId, current.trackId);
  for (const { id } of laps) if (id !== current.id) allowReferenceLap(context, id);
  context.set("gameId", session.gameId);
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: question }]);
  bindSegmentGaps(context, () => getLapById(current.id), resolveLapSegments);
  bindCornerCoaching(context, { branchLaps: laps });
  return laps.slice(-LISTED_LAPS).map(({ id, lapNumber, lapTime, isValid }) => ({ lapId: id, lap: lapNumber, timeS: lapTime, valid: isValid }));
}

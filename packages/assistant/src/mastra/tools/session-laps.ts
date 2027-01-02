import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { getLapMetaById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { allowReferenceLap, resolveScopedLap, scopedSessionLaps } from "./lap-scope";

export const listSessionLapsTool = createTool({
  id: "list_session_laps",
  description: "List every recorded lap in the same session as the current lap: internal lapId, lap number, lap time in seconds, validity and which one is current. Call this whenever the driver asks about other laps, a different lap number or the whole session, then pass the returned lapIds to get_lap_insights, get_corner_coaching, get_corner_metrics or get_lap_window, or pass them together to compare_corner_across_laps for one corner across laps.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    available: z.boolean(),
    reason: z.string().optional(),
    laps: z.array(z.object({
      lapId: z.number(),
      lapNumber: z.number(),
      lapTime: z.number(),
      isValid: z.boolean(),
      invalidReason: z.string().optional(),
      current: z.boolean(),
    })),
  }),
  execute: async (_input, context) => {
    const requestContext = context?.requestContext;
    const currentId = resolveScopedLap(requestContext);
    const current = await getLapMetaById(currentId);
    if (!current?.gameId) return { available: false, reason: "Current lap not found", laps: [] };
    const roster = scopedSessionLaps(requestContext, await getSessionLaps(current.gameId, current.sessionId));
    for (const lap of roster) if (lap.id !== currentId) allowReferenceLap(requestContext!, lap.id);
    return {
      available: true,
      laps: roster.map(lap => ({
        lapId: lap.id,
        lapNumber: lap.lapNumber,
        lapTime: lap.lapTime,
        isValid: lap.isValid,
        invalidReason: lap.invalidReason ?? undefined,
        current: lap.id === currentId,
      })).sort((a, b) => a.lapNumber - b.lapNumber),
    };
  },
});

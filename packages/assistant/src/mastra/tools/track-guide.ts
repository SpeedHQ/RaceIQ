/**
 * Mastra tool: getTrackGuide
 *
 * Exposes the expert track guide data as a callable tool for AI agents.
 * Chat agents can invoke this mid-conversation when the driver asks about
 * a specific track's corners, racing line, or technique.
 *
 * Also usable as a workflow step input.
 */
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { buildRequestedTrackGuideContext, getAvailableTrackGuides } from "@raceiq/assistant/ai/track-guides";
import { lapScopeGameId, lapScopeTrackId } from "./lap-scope";

function currentTrack(context?: { get(key: string): unknown }) {
  const gameId = lapScopeGameId(context);
  const trackId = lapScopeTrackId(context);
  if (typeof gameId !== "string" || typeof trackId !== "string") return undefined;
  const { slug } = resolveTrack(gameId, trackId);
  return slug ? { name: resolveTrackName(trackId, gameId), slug } : undefined;
}

export const getTrackGuideTool = createTool({
  id: "get-track-guide",
  description:
    "Fetch expert corner-by-corner track knowledge for a racing circuit. " +
    "Returns ideal technique, common traps, and priority corners. " +
    "Use this when discussing a specific track, reviewing a lap, or the driver asks about racing line / braking / technique at a circuit.",
  inputSchema: z.object({
    trackName: z
      .string()
      .describe(
        "Track name or identifier — e.g. 'Spa', 'Silverstone', 'Monza', 'Suzuka'. " +
        "Can be a full display name or short name."
      ),
  }),
  outputSchema: z.object({
    guide: z.string().describe("Formatted track guide text, or empty string if no guide is available"),
    available: z.boolean().describe("Whether a guide was found for this track and layout"),
  }),
  execute: async (inputData, context) => {
    const guide = buildRequestedTrackGuideContext(inputData.trackName, currentTrack(context?.requestContext));
    return {
      guide,
      available: guide.length > 0,
    };
  },
});

export const listTrackGuidesTool = createTool({
  id: "list-track-guides",
  description:
    "List all tracks that have expert guides available. " +
    "Use this when the driver asks which tracks have detailed coaching data.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    tracks: z.array(z.string()).describe("Track IDs with available guides"),
  }),
  execute: async () => {
    return { tracks: getAvailableTrackGuides() };
  },
});

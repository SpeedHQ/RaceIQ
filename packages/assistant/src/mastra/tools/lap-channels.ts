import { getLapIdentitiesByIds } from "@raceiq/backend-core/db/lap-read-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { resolveScopedLap } from "./lap-scope";

export const channelIds = z.array(z.string()).max(12);

function lapChannels(gameId: GameId): TelemetryVariableDefinition[] {
  return TELEMETRY_CATALOG.variables.filter((variable) => variable.games[gameId].kind !== "unavailable"
    && (variable.valueType === "number" || variable.valueType === "boolean")
    && !variable.id.includes("competitor"));
}

export function selectChannels(gameId: GameId, ids: readonly string[]): TelemetryVariableDefinition[] {
  if (!ids.length) return [];
  const available = new Map<string, TelemetryVariableDefinition>(lapChannels(gameId).map((variable) => [variable.id, variable]));
  const unknown = ids.filter((id) => !available.has(id));
  if (unknown.length) throw new Error(`Not recorded in this game: ${unknown.join(", ")}. Choose ids from list_channels.`);
  return ids.map((id) => available.get(id)!);
}

export const listChannelsTool = createTool({
  id: "list-channels",
  description: "List every channel recorded for the driver's own car in this lap's game, with its unit and per-wheel order. Pass the ids to get_lap_window to read samples, or to compare_channels where offered.",
  inputSchema: z.object({ lapId: z.number().int().positive().optional() }),
  execute: async (input, ctx) => {
    const [lap] = await getLapIdentitiesByIds([resolveScopedLap(ctx?.requestContext, input.lapId)]);
    if (!lap) throw new Error("Recorded lap telemetry unavailable.");
    return {
      channels: Object.fromEntries(lapChannels(lap.gameId).map((variable) => [variable.id, variable.shape === "per-wheel" && variable.ordering ? `${variable.canonicalUnit}, ${variable.ordering.join("/")}` : variable.canonicalUnit])),
    };
  },
});

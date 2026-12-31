/**
 * Build the system prompt for the chat agent from the lap's telemetry.
 */
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { Tune } from "@raceiq/shared/racing/tuning/types";
import type { GameId } from "@raceiq/shared/games/ids";
import { generateExport, type UnitSystem, type TemperatureUnit } from "@raceiq/backend-core/lap-analysis/report"
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { buildCornerData, type CornerDef } from "./corner-data";
import type { PromptLap } from "./prompt-lap";
import { formatTuneForPrompt } from "./format-tune";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { aiLanguageInstruction } from "@raceiq/shared/integrations/ai/language";
import { ADJUSTMENT_FORMAT_PROMPT, CHAT_CORNER_NAMES_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";

function chatSystemPrompt(unit: UnitSystem, temperatureUnit: TemperatureUnit, language: string) {
  const baseUnits = unit === "metric" ? "km/h, meters, bar" : "mph, feet, psi";
  const units = `${baseUnits}, °${temperatureUnit}`;
  return `You are a racing engineer. Answer the driver's questions about their lap using the telemetry data below.

Be brief. Use bullet points. Cite specific numbers in ${units}. Address them as "you". Temperature unit for this session is °${temperatureUnit}. No JSON output.${ADJUSTMENT_FORMAT_PROMPT}${CHAT_CORNER_NAMES_PROMPT}${aiLanguageInstruction(language)}`;
}

export function formatLapChatIdentity(lap: { id?: number; lapNumber: number; lapTime: number }): string {
  return `Current lap: Lap #${lap.lapNumber} — ${lap.lapTime.toFixed(3)}s\nInternal lap reference (for RaceIQ tools only; never ask the driver to look it up): ${lap.id ?? "unavailable"}`;
}

export function buildChatSystemPrompt(
  lap: PromptLap,
  packets: TelemetryPacket[],
  corners: CornerDef[],
  unit: UnitSystem = "metric",
  temperatureUnit: TemperatureUnit = unit === "metric" ? "C" : "F",
  tune?: Tune,
  language: string = "en",
): string {
  const gameId: GameId = lap.gameId ?? packets[0]?.gameId;
  const serverAdapter = tryGetServerGame(gameId);
  const carIdentity = lap.carId;
  const trackIdentity = lap.trackId;
  const gameName = serverAdapter?.displayName ?? gameId ?? "unknown game";
  const carName = resolveCarName(carIdentity, gameId);
  const trackName = resolveTrackName(trackIdentity, gameId);

  const exportText = generateExport(lap, packets, unit, temperatureUnit);
  const cornerData = buildCornerData(packets, corners, unit === "metric" ? "kmh" : "mph");

  let tuneText = "";
  if (tune) {
    tuneText =
      "\n" +
      formatTuneForPrompt({
        name: tune.name,
        author: tune.author,
        category: tune.category,
        settings: tune.settings,
      }) +
      "\n";
  }

  // Game-specific extended context
  let extendedContext = "";
  if (serverAdapter?.buildAiContext && packets.length > 0) {
    extendedContext = serverAdapter.buildAiContext(packets);
  }

  // Game-specific system prompt override (use chat version, not analysis JSON version)
  const gameSystemNote = serverAdapter?.aiSystemPrompt ? `\nGame-specific notes: This is ${serverAdapter.aiSystemPrompt.split("\n")[0]}\n` : "";

  return `${chatSystemPrompt(unit, temperatureUnit, language)}
${gameSystemNote}
--- SESSION IDENTITY ---
Game: ${gameName}
Game ID: ${gameId ?? "unknown"}
Car: ${carName}
Car ID: ${carIdentity}
Track: ${trackName}
Track ID: ${trackIdentity}
${formatLapChatIdentity(lap)}
--- LAP CONTEXT ---
Car: ${carName}
Track: ${trackName}
Lap #${lap.lapNumber} — ${lap.lapTime.toFixed(3)}s${lap.isValid ? "" : " (INVALID)"}
${tuneText}
--- TELEMETRY DATA ---
${exportText}
${cornerData}
${extendedContext}`;
}

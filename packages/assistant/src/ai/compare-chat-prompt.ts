/**
 * System prompt for the compare-chat agent.
 * Provides comparison context; cached analyses are retrieved through the
 * visible get_lap_analysis tool call instead of being embedded here.
 */
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonResult } from "@raceiq/backend-core/lap-analysis/comparison";
import type { UnitSystem, TemperatureUnit } from "@raceiq/backend-core/lap-analysis/report";
import { getPromptCarName, getPromptTrackName, compareEngineerPersona, compareLapHeader } from "./compare-engineer";
import { buildSegmentTimingTable, type PromptSegment } from "./inputs-compare-prompt";
import { CHAT_CORNER_ACTIONS_PROMPT, TRACK_GUIDE_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";

interface LapInfo {
  id: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  carId: string;
  trackId: string;
  gameId?: GameId;
}

function summarizeComparison(comp: ComparisonResult): string {
  const td = comp.timeDelta;
  if (!td.length) return "";
  const final = td[td.length - 1];
  let maxAhead = 0; // most negative (B ahead)
  let maxBehind = 0; // most positive (A ahead… wait, sign convention says positive = A slower / B gaining)
  let maxAheadIdx = 0;
  let maxBehindIdx = 0;
  for (let i = 0; i < td.length; i++) {
    if (td[i] < maxAhead) {
      maxAhead = td[i];
      maxAheadIdx = i;
    }
    if (td[i] > maxBehind) {
      maxBehind = td[i];
      maxBehindIdx = i;
    }
  }
  const distAtAhead = comp.distances[maxAheadIdx];
  const distAtBehind = comp.distances[maxBehindIdx];

  const corners = [...comp.cornerDeltas]
    .sort((a, b) => Math.abs(b.deltaSeconds) - Math.abs(a.deltaSeconds))
    .slice(0, 8);

  let out = `--- COMPARISON SUMMARY ---\n`;
  out += `Final time delta (A − B): ${final >= 0 ? "+" : ""}${final.toFixed(3)}s `;
  out += `(positive = A is slower)\n`;
  out += `Largest A-lead: ${maxAhead.toFixed(3)}s at ${distAtAhead.toFixed(0)}m\n`;
  out += `Largest B-lead: ${maxBehind.toFixed(3)}s at ${distAtBehind.toFixed(0)}m\n`;
  if (corners.length) {
    out += `Top corner deltas (A − B, seconds):\n`;
    for (const c of corners) {
      const sign = c.deltaSeconds >= 0 ? "+" : "";
      out += `  ${c.label}: ${sign}${c.deltaSeconds.toFixed(3)}s (A=${c.timeA.toFixed(3)}s, B=${c.timeB.toFixed(3)}s)\n`;
    }
  }
  return `${out}\n`;
}

export function buildCompareChatContext(
  lapA: LapInfo,
  lapB: LapInfo,
  comparison: ComparisonResult,
  segments: PromptSegment[] | null = null,
): string {
  const carA = getPromptCarName(lapA.carId, lapA.gameId);
  const carB = getPromptCarName(lapB.carId, lapB.gameId);
  const trackName = getPromptTrackName(lapA.trackId, lapA.gameId);
  const finalDelta =
    comparison.timeDelta[comparison.timeDelta.length - 1] ??
    lapA.lapTime - lapB.lapTime;
  return `${compareLapHeader(trackName, carA, carB, lapA, lapB, finalDelta)}
${summarizeComparison(comparison)}

SERVER-AUTHORITATIVE PER-SEGMENT TIMINGS (positive Δ = Lap A slower):
${buildSegmentTimingTable(comparison, segments)}

Use these computed deltas as authoritative. Explain why they differ using telemetry/tools; do not recalculate or invent timing deltas.
Explain where time is gained or lost using measured corner deltas.`;
}

export function buildCompareChatSystemPrompt(
  lapA: LapInfo,
  lapB: LapInfo,
  comparison: ComparisonResult,
  unit: UnitSystem = "metric",
  temperatureUnit: TemperatureUnit = "C",
  language = "en",
): string {
  return `${compareEngineerPersona(unit, temperatureUnit, language)}${TRACK_GUIDE_PROMPT}

Answer the driver's comparison question from the measured telemetry. Use get_lap_analysis only if the driver asks about an existing report. Never generate a report unless explicitly requested.

${buildCompareChatContext(lapA, lapB, comparison)}${CHAT_CORNER_ACTIONS_PROMPT}`;
}

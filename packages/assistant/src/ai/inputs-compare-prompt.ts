/**
 * Builds the AI prompt for comparing the driver inputs (throttle, brake, steering)
 * of two laps, broken down per track segment. Consumes the aligned 1-meter traces
 * from `compareLaps` plus a list of named segments (corners + straights).
 */
import { z } from "zod";
import type { ComparisonResult } from "@raceiq/backend-core/lap-analysis/comparison";
import { getPromptCarName, getPromptTrackName, compareLapHeader } from "./compare-engineer";
import type { GameId } from "@raceiq/shared/games/ids";
import { buildTrackGuideContext } from "./track-guides";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import { segmentPromptNames } from "@raceiq/shared/racing/tracks/segment-label";
import { computeStatsRange, steerScaleFor, type InputStats } from "@raceiq/backend-core/lap-analysis/metrics";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { CornerActionsInputSchema } from "@raceiq/shared/integrations/ai/corner-action";
import { CORNER_ACTIONS_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";

/**
 * Zod schema for the per-segment inputs comparison output.
 *
 * `type` (corner/straight) is NOT asked of the model — it is deterministic and
 * gets merged in post-response from the source segment definition. This avoids
 * the common failure where the model marks real corners as "straight".
 */
export const InputsCompareSchema = z.object({
  verdict: z.string().describe("1-2 sentence top-line summary of input differences across the lap."),
  segments: z
    .array(
      z.object({
        name: z.string().describe("Segment name from the prompt's segment list."),
        deltaSeconds: z.number().optional().describe("Measured Lap A minus Lap B segment time in seconds. Omit when unavailable."),
        throttle: z.string().describe("1 sentence on throttle input differences."),
        brake: z.string().describe("1 sentence on brake input differences."),
        steering: z.string().describe("1 sentence on steering input differences."),
        action: z
          .string()
          .describe(
            "1 short imperative sentence telling the driver of Lap A what to change to match Lap B in this segment. MUST include at least one concrete numeric value (meters, km/h, %, seconds, or gear). Examples: 'Brake 10m later and release 0.2s earlier into the apex.', 'Carry 4 km/h more minimum corner speed.', 'Hit 100% throttle 15m earlier on exit.' Lap B is the target.",
          ),
        severity: z.enum(["minor", "moderate", "major"]),
      }),
    )
    .min(1)
    .describe("ONE entry per track segment, in the order given by the prompt. MUST NOT be empty."),
  coaching: z.array(
    z.object({
      tip: z.string(),
      detail: z.string(),
      targetLap: z.literal("A"),
    }),
  ),
  /** Validated inline corner references; malformed entries are dropped. */
  actions: CornerActionsInputSchema,
});

export type InputsCompareResult = z.infer<typeof InputsCompareSchema>;

export interface LapInfo {
  id?: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  carId: string;
  trackId: string;
  gameId?: GameId;
}

export interface PromptSegment {
  name: string;
  type: "corner" | "straight";
  startFrac: number;
  endFrac: number;
  /** Official turn numbering this section accounts for (#84). Renders "T2-4 Name". */
  number?: number;
  covers?: number[];
}

function pct(n: number) {
  return `${(n * 100).toFixed(1)}%`;
}

function tireHealthLine(
  startWear: number | undefined,
  endWear: number | undefined,
  available: boolean,
): string {
  if (
    !available ||
    startWear === undefined ||
    !Number.isFinite(startWear) ||
    startWear < 0 ||
    startWear > 1 ||
    endWear === undefined ||
    !Number.isFinite(endWear) ||
    endWear < 0 ||
    endWear > 1
  ) {
    return "Unavailable";
  }
  const startHealth = 1 - startWear;
  const endHealth = 1 - endWear;
  return `${pct(startHealth)}→${pct(endHealth)} (Δ${pct(startHealth - endHealth)})`;
}

function mOrDash(v: number | null): string {
  return v == null ? "—" : `${v.toFixed(0)}m`;
}

function statsLine(label: string, s: InputStats): string {
  const lines = [
    `${label}: thr avg ${pct(s.throttleAvg)}/max ${pct(s.throttleMax)}/full ${pct(s.fullThrottlePctDist)} | brk avg ${pct(s.brakeAvg)}/max ${pct(s.brakeMax)}/on ${pct(s.brakingPctDist)}/${s.brakeApplications}ev | str |avg| ${pct(s.steerAbsAvg)}/|max| ${pct(s.steerAbsMax)}/Δ${s.steeringSmoothness.toFixed(3)}`,
    `${label} events: brake_on @${mOrDash(s.brakeOnDist)}, brake_off @${mOrDash(s.brakeOffDist)}, peak_brake ${pct(s.peakBrakeValue)} @${mOrDash(s.peakBrakeDist)}, full_throttle @${mOrDash(s.fullThrottleDist)}, lift_off_throttle @${mOrDash(s.liftOffThrottleDist)}`,
    `${label} speed: min ${s.minSpeed.toFixed(1)} km/h @${mOrDash(s.minSpeedDist)}, max ${s.maxSpeed.toFixed(1)} km/h @${mOrDash(s.maxSpeedDist)}`,
  ];
  return lines.join("\n  ");
}

/** Render a clean tabular view of per-segment timings + delta. */
function formatSegmentTable(
  rows: {
    name: string;
    type: string;
    timeA: number;
    timeB: number;
    delta: number;
  }[],
): string {
  if (rows.length === 0) return "(no segments)";
  const nameW = Math.max(8, ...rows.map((r) => r.name.length + (r.type === "corner" ? 2 : 0)));
  const header = `${"Segment".padEnd(nameW)}  ${"A".padStart(8)}  ${"B".padStart(8)}  ${"+/-".padStart(8)}`;
  const sep = "-".repeat(header.length);
  const lines = rows.map((r) => {
    const label = r.type === "corner" ? `${r.name}*` : r.name; // mark corners with *
    const a = r.timeA.toFixed(3);
    const b = r.timeB.toFixed(3);
    const sign = r.delta >= 0 ? "+" : "";
    const d = `${sign}${r.delta.toFixed(3)}`;
    return `${label.padEnd(nameW)}  ${a.padStart(8)}  ${b.padStart(8)}  ${d.padStart(8)}`;
  });
  return [header, sep, ...lines, "(* = corner)"].join("\n");
}

function firstIndexAtOrAfter(distances: ComparisonResult["distances"], target: number, from: number): number {
  let index = from;
  while (index < distances.length && distances[index] < target) index++;
  return index;
}

/** Build server-authoritative per-segment timing rows for any compare flow. */
export function buildSegmentTimingTable(
  comparison: ComparisonResult,
  segments: PromptSegment[] | null,
): string {
  const useSegs = segments && segments.length > 0 ? segments : fallbackSegments(8);
  const distances = comparison.distances;
  const totalDist = distances[distances.length - 1] - distances[0] || 1;
  const startDist = distances[0] ?? 0;
  const labels = segmentPromptNames(useSegs);
  const rows: { name: string; type: string; timeA: number; timeB: number; delta: number }[] = [];

  for (const [index, segment] of useSegs.entries()) {
    const startD = startDist + segment.startFrac * totalDist;
    const endD = startDist + segment.endFrac * totalDist;
    const lo = firstIndexAtOrAfter(distances, startD, 0);
    const hi = firstIndexAtOrAfter(distances, endD, lo);
    if (hi - lo < 2) continue;
    const timeA = (comparison.lapA.elapsedTime[hi - 1] ?? 0) - (comparison.lapA.elapsedTime[lo] ?? 0);
    const timeB = (comparison.lapB.elapsedTime[hi - 1] ?? 0) - (comparison.lapB.elapsedTime[lo] ?? 0);
    rows.push({ name: labels[index], type: segment.type, timeA, timeB, delta: timeA - timeB });
  }

  return formatSegmentTable(rows);
}

/** Synthesise evenly spaced segments when the track has no metadata. */
export function fallbackSegments(count: number): PromptSegment[] {
  const segs: PromptSegment[] = [];
  for (let i = 0; i < count; i++) {
    segs.push({
      name: `Section ${i + 1}`,
      type: "straight",
      startFrac: i / count,
      endFrac: (i + 1) / count,
    });
  }
  return segs;
}

/**
 * Builds the USER message for the inputs-compare flow: the task, the output
 * requirements, and the telemetry data.
 *
 * Deliberately carries no persona, units, or language instruction — those
 * belong in the system message, which compareEngineerAgent supplies from
 * settings. Passing them here as well shipped the persona twice per request.
 */
export function buildInputsComparePrompt(
  lapA: LapInfo,
  lapB: LapInfo,
  comparison: ComparisonResult,
  segments: PromptSegment[] | null,
  /** Pre-fetched track guide text. When provided, skips internal lookup. */
  externalTrackGuide?: string,
  /** Per-lap precomputed insight blocks. */
  precomputedInsights?: string,
): string {
  const carA = getPromptCarName(lapA.carId, lapA.gameId);
  const carB = getPromptCarName(lapB.carId, lapB.gameId);
  const trackIdentity = lapA.trackId;
  const trackName = getPromptTrackName(trackIdentity, lapA.gameId);
  const { slug } = resolveTrack(lapA.gameId, trackIdentity);
  const trackGuide = externalTrackGuide ?? buildTrackGuideContext(trackName, { slug, gameId: lapA.gameId });
  const finalDelta = comparison.timeDelta[comparison.timeDelta.length - 1] ?? 0;

  const useSegs = segments && segments.length > 0 ? segments : fallbackSegments(8);

  // Steering is raw game units in the traces; each lap normalises with its own
  // game's convention (the two laps can come from different games).
  const steerScaleA = steerScaleFor(lapA.gameId);
  const steerScaleB = steerScaleFor(lapB.gameId);
  const adapterA = lapA.gameId ? tryGetGame(lapA.gameId) : undefined;
  const adapterB = lapB.gameId ? tryGetGame(lapB.gameId) : undefined;
  const tireWearAvailableA =
    !adapterA ||
    resolveAnalysisTelemetry(adapterA).tireHealth.source !== "unavailable";
  const tireWearAvailableB =
    !adapterB ||
    resolveAnalysisTelemetry(adapterB).tireHealth.source !== "unavailable";

  const distances = comparison.distances;
  const totalDist = distances[distances.length - 1] - distances[0] || 1;
  const startDist = distances[0];

  // For each segment, compute per-lap stats + segment time delta
  // Also build a clean tabular row so the model sees segment timing as concrete data.
  const segLines: string[] = [];
  const tableRows: {
    name: string;
    type: string;
    timeA: number;
    timeB: number;
    delta: number;
  }[] = [];
  // Label corners exactly as the analyst prompt and the expert guide do — "Eau
  // Rouge/Raidillon (2-4)", not the map's "T2-4 Eau Rouge/Raidillon" — so every
  // part of the prompt refers to a corner by the same string. Per *entry*, not
  // per piece: each row below is one timed segment, so a grouped complex needs
  // a label on every apex rather than a blank after the first.
  const segLabels = segmentPromptNames(useSegs);
  for (const [segIdx, seg] of useSegs.entries()) {
    const segLabel = segLabels[segIdx];
    const startD = startDist + seg.startFrac * totalDist;
    const endD = startDist + seg.endFrac * totalDist;
    // Find indices via linear scan (distances is monotonic)
    const lo = firstIndexAtOrAfter(distances, startD, 0);
    const hi = firstIndexAtOrAfter(distances, endD, lo);
    if (hi - lo < 2) continue;

    const elA = comparison.lapA.elapsedTime;
    const elB = comparison.lapB.elapsedTime;
    const segTimeA = (elA[hi - 1] ?? 0) - (elA[lo] ?? 0);
    const segTimeB = (elB[hi - 1] ?? 0) - (elB[lo] ?? 0);
    const segDelta = segTimeA - segTimeB;

    const sA = computeStatsRange(comparison.lapA.throttle, comparison.lapA.brake, comparison.lapA.steer, comparison.lapA.speed, distances, lo, hi, steerScaleA);
    const sB = computeStatsRange(comparison.lapB.throttle, comparison.lapB.brake, comparison.lapB.steer, comparison.lapB.speed, distances, lo, hi, steerScaleB);

    // Fuel + tire health snapshot at segment start/end.
    const fuelStartA = comparison.lapA.fuel[lo] ?? 0;
    const fuelEndA = comparison.lapA.fuel[hi - 1] ?? 0;
    const fuelStartB = comparison.lapB.fuel[lo] ?? 0;
    const fuelEndB = comparison.lapB.fuel[hi - 1] ?? 0;
    const tireHealthA = tireHealthLine(
      comparison.lapA.tireWear[lo],
      comparison.lapA.tireWear[hi - 1],
      tireWearAvailableA,
    );
    const tireHealthB = tireHealthLine(
      comparison.lapB.tireWear[lo],
      comparison.lapB.tireWear[hi - 1],
      tireWearAvailableB,
    );

    tableRows.push({
      name: segLabel,
      type: seg.type,
      timeA: segTimeA,
      timeB: segTimeB,
      delta: segDelta,
    });

    const startMeters = (startD - startDist).toFixed(0);
    const endMeters = (endD - startDist).toFixed(0);
    const sgn = segDelta >= 0 ? "+" : "";
    segLines.push(
      `[${segLabel}] (${seg.type}, ${startMeters}-${endMeters}m) Δ=${sgn}${segDelta.toFixed(3)}s A=${segTimeA.toFixed(3)}s B=${segTimeB.toFixed(3)}s
  ${statsLine("A", sA)}
  ${statsLine("B", sB)}
  Fuel:        A ${pct(fuelStartA)}→${pct(fuelEndA)} (Δ${pct(fuelStartA - fuelEndA)})  |  B ${pct(fuelStartB)}→${pct(fuelEndB)} (Δ${pct(fuelStartB - fuelEndB)})
  Tire health: A ${tireHealthA}  |  B ${tireHealthB}`,
    );
  }

  // Build the explicit list of expected segment names so the model can't forget them
  const segNames = segLabels.map((l) => `"${l}"`).join(", ");
  const expectedCount = useSegs.length;

  // No persona prefix here: this string is sent as the USER message, and
  // compareEngineerAgent already carries the persona (built from the same
  // settings) as its system instructions. Prepending it here shipped the whole
  // persona twice in every request.
  return `This task: produce a structured per-segment comparison of driver inputs (throttle, brake, steering) plus coaching for Lap A. Lap B is the target.${lapA.id !== undefined && lapB.id !== undefined ? `\nTool lap IDs: Lap A = ${lapA.id}; Lap B = ${lapB.id}. Inspect Lap A before Lap B.` : ""}

CRITICAL OUTPUT REQUIREMENTS:
- Your "segments" array MUST contain EXACTLY ${expectedCount} entries.
- Each entry's "name" must match one of these values, in this exact order: [${segNames}].
- Do NOT skip segments. Do NOT add extra segments. Do NOT return an empty segments array.
- Even if A and B are nearly identical in a segment, output an entry saying so (severity: "minor").

Output JSON only with this exact shape:
{
  "verdict": "1-2 sentence top-line summary of input differences across the lap",
  "segments": [
    {
      "name": "<one of the segment names listed above>",
      "deltaSeconds": -0.123,
      "throttle": "1 sentence on throttle differences in this segment",
      "brake": "1 sentence on brake differences",
      "steering": "1 sentence on steering differences",
      "action": "1 short imperative sentence telling the driver of Lap A exactly what to change in this segment",
      "severity": "minor" | "moderate" | "major"
    }
  ],
  "coaching": [
    { "tip": "actionable change", "detail": "why and how", "targetLap": "A" }
  ],
  "actions": [
    { "id": "a1", "cornerKey": "T1", "label": "T1", "target": "A", "path": "segments[0].action", "span": { "start": 0, "end": 2 } }
  ]
}

Rules:
- "severity" reflects how meaningful the input difference is in that segment, NOT the time delta magnitude.
- Use percentages for throttle/brake (e.g. "75% throttle"), describe steering as smoother/more aggressive/earlier/later.
- "action" must be a concrete imperative directed at the driver of Lap A for this segment, with Lap B as the target. It MUST contain at least one actionable numeric value — a distance (m), speed (km/h / mph), percentage (throttle/brake %), time (s), or gear. Vague instructions ("brake later", "be smoother") are NOT acceptable; you must quantify the change using the data in this segment. Examples: "Brake 12m later and release 0.2s earlier into the apex.", "Carry 4 km/h more minimum corner speed at 240m.", "Hit 100% throttle 15m earlier on exit (currently at 75% until 180m).". If both laps are essentially identical in this segment, or Lap A is faster in it, say "Keep current technique" (no number required in that case only).
- Top-level "coaching" is for the overall lap, max 5 tips, always for Lap A, and only where Lap A loses time to Lap B.

${compareLapHeader(trackName, carA, carB, lapA, lapB, finalDelta)}
${trackGuide}
Per-segment timings (positive Δ = Lap A is slower):
${formatSegmentTable(tableRows)}

Per-segment notes:
- Each segment has three per-lap data rows: aggregates, events, and speed.
- "events" row: brake_on / brake_off / peak_brake (with %) / full_throttle / lift_off_throttle — each with an absolute lap distance in meters. Subtract A's value from B's to compute concrete deltas like "brake 12m later" or "reach full throttle 9m earlier".
- "speed" row: minimum and maximum speed in km/h with the distance where each occurred. Use these to say "carry 4 km/h more minimum corner speed" type actions.
- "Fuel" lines show fuel level at the start and end of the segment plus consumption Δ. Use these to comment on whether one driver is burning more fuel through a section.
- "Tire health" lines show tire health at segment start and end (100% = fresh). "Unavailable" means simulator does not provide usable tire-wear telemetry; do not infer degradation.

To produce a concrete "action", you MUST diff the events/speed rows between Lap A and Lap B for the same segment and quote the resulting numbers. If Lap A brakes 120m into a corner and Lap B brakes at 132m, the action is "Brake 12m later into T1 (current brake point 120m, target 132m)." Do not produce actions without such numeric evidence.

${CORNER_ACTIONS_PROMPT}

${precomputedInsights ?? ""}
Segments to analyse (${expectedCount} total — produce EXACTLY ${expectedCount} entries in your "segments" array):
${segLines.join("\n\n")}`;
}

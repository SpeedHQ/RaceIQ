import { compareLaps, prepareComparisonAlignmentIndex } from "@raceiq/backend-core/lap-analysis/comparison";
import { lineCuesAvailable, measuredCornerCues } from "../../ai/compare-corner-cues";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { getLapById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { isCoachingPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { segmentPromptNames } from "@raceiq/shared/racing/tracks/segment-label";
import { coachingTrace, firstLossWindow, segmentPassage } from "../../ai/coaching-trace";
import { allowReferenceLap, scopedLapNumber, scopedSessionLaps } from "./lap-scope";

type Lap = LapMeta & { telemetry: TelemetryPacket[] };
type ResolveSegments = (track: string, game: string) => Promise<NamedSegment[]>;
const scopes = new WeakMap<object, { loadLap: () => Promise<Lap | null>; resolveSegments: ResolveSegments }>();

async function fastestReference(target: Lap, context?: object) {
  const { gameId, carId, trackId, sessionId } = target;
  if (!gameId || !carId || !trackId) return undefined;
  const roster = scopedSessionLaps(context, await getSessionLaps(gameId, sessionId));
  let fastest: (typeof roster)[number] | undefined;
  for (const lap of roster) {
    if (lap.id === target.id || lap.carId !== carId || lap.trackId !== trackId || !isCoachingPaceLap(lap)) continue;
    if (!lap.telemetryAvailable && !lap.standaloneCaptureReady && !cacheGet(lap.id)?.length) continue;
    if (!fastest || (lap.isValid !== fastest.isValid ? lap.isValid : lap.lapTime < fastest.lapTime || (lap.lapTime === fastest.lapTime && lap.id < fastest.id))) fastest = lap;
  }
  return fastest;
}

function focusLine(target: Lap, reference: Lap, corner: NamedSegment) {
  if (!lineCuesAvailable(target, reference)) return [];
  const targetFirst = target.id < reference.id;
  const [a, b] = targetFirst ? [target, reference] : [reference, target];
  const alignmentIndex = prepareComparisonAlignmentIndex(a.telemetry, b.telemetry);
  if (!alignmentIndex.worldProjected) return [];
  const { distances, lapA, lapB } = compareLaps(a.telemetry, b.telemetry, [], { alignmentIndex });
  const start = distances[0], span = distances[distances.length - 1] - start;
  const lo = distances.findIndex(d => d >= start + corner.startFrac * span);
  const hi = distances.findIndex(d => d >= start + corner.endFrac * span);
  if (lo < 0 || hi - lo < 2) return [];
  return measuredCornerCues(targetFirst ? lapA : lapB, targetFirst ? lapB : lapA, distances, lo, hi, lo, true, true)
    .filter(cue => cue.kind === "line")
    .map(cue => ({ phase: cue.phase, lapMetres: cue.atM, separationM: Math.abs(cue.changeM), referenceLine: Math.abs(cue.changeM) < 0.5 ? "similar" : cue.changeM > 0 ? "wider" : "tighter" }));
}

async function sessionGaps(target: Lap, resolveSegments: ResolveSegments, context: object) {
  const { gameId, trackId } = target;
  if (!gameId || !target.carId || !trackId) return { available: false, reason: "Missing car or track identity" };
  const fastest = await fastestReference(target, context);
  if (!fastest) return { available: false, reason: "No eligible reference lap with telemetry" };
  const identity = { targetLap: scopedLapNumber(context, target), referenceLap: fastest.lapNumber, referenceLapId: fastest.id, practiceComparison: !target.isValid || !fastest.isValid };
  const segments = await resolveSegments(trackId, gameId);
  if (!segments.length) return { ...identity, available: false, reason: "No named segment boundaries" };
  const reference = await getLapById(fastest.id);
  if (!reference || reference.telemetry.length < 2) return { ...identity, available: false, reason: "Reference telemetry unavailable" };
  const a = coachingTrace(target.telemetry, target.lapTime), b = coachingTrace(reference.telemetry, reference.lapTime);
  if (!a || !b) return { ...identity, available: false, reason: "Incomplete or inconsistent distance or lap clock" };
  const names = segmentPromptNames(segments);
  const rows = segments.map((segment, i) => {
    const t = segmentPassage(a, segment.startFrac, segment.endFrac)?.seconds ?? null;
    const r = segmentPassage(b, segment.startFrac, segment.endFrac)?.seconds ?? null;
    return { name: names[i], type: segment.type, targetSeconds: t, referenceSeconds: r, targetMinusReferenceSeconds: t !== null && r !== null ? +(t - r).toFixed(3) : null };
  });
  const losses = rows.map((row, i) => ({ row, i })).filter(({ row }) => (row.targetMinusReferenceSeconds ?? 0) > 0)
    .sort((x, y) => y.row.targetMinusReferenceSeconds! - x.row.targetMinusReferenceSeconds!);
  const largest = losses[0];
  let largestLoss = null;
  if (largest) {
    const segment = segments[largest.i];
    const preceding = segments[largest.i - 1];
    const lineCorner = segment.type === "corner" ? segment : preceding?.type === "corner" && preceding.endFrac === segment.startFrac ? preceding : null;
    largestLoss = { ...largest.row, firstGrowingWindow: firstLossWindow(a, b, segment.startFrac, segment.endFrac),
      drivenLine: lineCorner ? { corner: names[segment === lineCorner ? largest.i : largest.i - 1], phases: focusLine(target, reference, lineCorner) } : null,
      precedingCornerExit: segment.type === "straight" && preceding?.type === "corner" && preceding.endFrac === segment.startFrac
        ? { name: names[largest.i - 1], targetKmh: a.sample(segment.startFrac)?.speedKmh, referenceKmh: b.sample(segment.startFrac)?.speedKmh } : null };
  }
  return { ...identity, available: true, segments: rows, rankedLosses: losses.map(({ row }) => row.name), largestLoss };
}

export const lapOverviewTools = ["get_lap_insights", "get_segment_gaps"] as const;
export const lapOverviewContextKey = "raceiq.lapOverview";

export async function recalledLapOverview(lap: Lap, messages: readonly { role?: string; parts?: unknown[] }[]) {
  const evidence: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (const message of [...messages].reverse()) {
    if (message.role !== "assistant") continue;
    for (const raw of [...(message.parts ?? [])].reverse()) {
      const part = raw as { type?: string; state?: string; input?: { lapId?: number }; output?: { available?: boolean; lapId?: number; referenceLapId?: number; rankedLosses?: string[]; largestLoss?: { drivenLine?: unknown } | null } };
      const name = lapOverviewTools.find(tool => part.type === `tool-${tool}`);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      if (part.state !== "output-available" || !part.output?.available) continue;
      if (name === "get_lap_insights" && part.output.lapId !== lap.id) continue;
      if (name === "get_segment_gaps" && (!part.output.rankedLosses || (part.output.largestLoss && !("drivenLine" in part.output.largestLoss)) || !part.output.referenceLapId || part.output.referenceLapId !== (await fastestReference(lap))?.id)) continue;
      evidence[name] = part.output;
    }
    if (seen.size === lapOverviewTools.length) break;
  }
  return evidence;
}

export function bindSegmentGaps(context: object, loadLap: () => Promise<Lap | null>, resolveSegments: ResolveSegments) {
  scopes.set(context, { loadLap, resolveSegments });
}

export const getSegmentGapsTool = createTool({
  id: "get_segment_gaps",
  description: "Measure segments against the fastest eligible valid reference, falling back to an invalid pace lap. Label practiceComparison results as practice comparisons involving an invalid lap, not valid benchmarks. Positive seconds mean slower; null means unmeasured. Time gaps do not establish a cause.",
  inputSchema: z.object({}),
  execute: async (_, context) => {
    const requestContext = context?.requestContext;
    const scope = requestContext && scopes.get(requestContext);
    if (!requestContext || !scope) return { available: false, reason: "No current lap" };
    const lap = await scope.loadLap();
    if (!lap) return { available: false, reason: "Current lap not found" };
    const gaps = await sessionGaps(lap, scope.resolveSegments, requestContext);
    if ("referenceLapId" in gaps) allowReferenceLap(requestContext, gaps.referenceLapId);
    return gaps;
  },
});

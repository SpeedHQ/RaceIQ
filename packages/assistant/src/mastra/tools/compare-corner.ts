import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { runLapRangeJob, type LapOutcome } from "@raceiq/backend-core/db/lap-range-fan-out";
import { getLapById, getLapMetaById } from "@raceiq/backend-core/db/lap-read-queries";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { loadSettings } from "@raceiq/runtime-config/settings";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { formatTurnNumbers, segmentPromptNames, turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import { cornerPassJob, cornerPassMetrics, cornerPassRange, type ComparedCorner, type CornerPass, type CornerPassMetric } from "../../ai/corner-passes";
import { cornerMatchesId, type ResolveLapCorners } from "./corner-metrics";
import { assertLapInBoundScope } from "./lap-scope";

interface CompareCornerDependencies {
  readonly resolveSegments: (trackId: string, gameId: string) => Promise<readonly NamedSegment[]>;
  /** Used when the track has no segments. */
  readonly resolveCorners: ResolveLapCorners;
}

interface NamedCorner extends ComparedCorner {
  readonly index: number;
  readonly names: readonly string[];
}

const TYPICAL_LAP_METRES = 5000;
const FULL_LAP_SHARE = 0.98;
const TURN_NUMBER = /^(?:t|turn|corner)?\s*(\d+)$/;
const columns = ["lapId", "lapNumber", ...cornerPassMetrics, "clean"] as const;

const normalizeName = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function segmentCorners(segments: readonly NamedSegment[]): NamedCorner[] {
  const promptNames = segmentPromptNames([...segments]);
  const corners: NamedCorner[] = [];
  for (const [position, segment] of segments.entries()) {
    if (segment.type !== "corner") continue;
    const start = Math.max(0, Math.min(1, segment.startFrac)), end = Math.max(0, Math.min(1, segment.endFrac));
    if (end <= start) continue;
    const numbers = turnNumbers(segment);
    const label = numbers.length > 0 ? `T${formatTurnNumbers(numbers)}` : `T${corners.length + 1}`;
    corners.push({ index: corners.length, label, names: [label, promptNames[position]!, segment.name], unit: "fraction", start, end });
  }
  return corners;
}

async function resolveCorners(lapId: number, trackId: string, gameId: string, { resolveSegments, resolveCorners }: CompareCornerDependencies): Promise<NamedCorner[]> {
  const corners = segmentCorners(await resolveSegments(trackId, gameId));
  if (corners.length > 0) return corners;
  const lap = await getLapById(lapId);
  if (!lap?.telemetry.length) return [];
  return (await resolveCorners(trackId, gameId, lap.telemetry)).map(({ index, label, distanceStart, distanceEnd }) => ({ index, label, names: [label], unit: "metres", start: distanceStart, end: distanceEnd }));
}

function matchCorners(corners: readonly NamedCorner[], wanted: string): readonly NamedCorner[] {
  const name = normalizeName(wanted);
  if (!name) return [];
  const exact = corners.filter(({ names }) => names.some((candidate) => normalizeName(candidate) === name));
  if (exact.length > 0) return exact;
  const number = TURN_NUMBER.exec(name)?.[1];
  if (number) return corners.filter((corner) => cornerMatchesId(corner, Number(number)));
  return corners.filter(({ names }) => names.some((candidate) => ` ${normalizeName(candidate)} `.includes(` ${name} `)));
}

const displayName = ({ label, names }: NamedCorner) => names[1] && normalizeName(names[1]) !== normalizeName(label) ? names[1] : label;

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Corners sit at a share of lap distance, so a lap that misses part of the track would be measured somewhere else. */
function rejectPartialLaps(outcomes: readonly LapOutcome<CornerPass>[]): LapOutcome<CornerPass>[] {
  const lengths = outcomes.flatMap((outcome) => (outcome.available ? [outcome.value.lapMetres] : []));
  const fullLap = lengths.length < 3 ? Math.max(...lengths) : median(lengths);
  return outcomes.map((outcome) => {
    if (!outcome.available) return outcome;
    const { lapMetres, lapTime, invalidReason } = outcome.value;
    if (lapTime > 0 && invalidReason !== "incomplete" && lapMetres >= FULL_LAP_SHARE * fullLap) return outcome;
    return { lapId: outcome.lapId, available: false, code: "failed", reason: "Lap does not cover the whole track" };
  });
}

function groupLapIds<Item extends { readonly lapId: number }, Key extends object>(items: readonly Item[], keyOf: (item: Item) => Key): (Key & { lapIds: number[] })[] {
  const groups = new Map<string, Key & { lapIds: number[] }>();
  for (const item of items) {
    const key = keyOf(item), id = JSON.stringify(key);
    const group = groups.get(id) ?? { ...key, lapIds: [] };
    group.lapIds.push(item.lapId);
    groups.set(id, group);
  }
  return [...groups.values()];
}

function summarize(outcomes: readonly LapOutcome<CornerPass>[]) {
  const passes = outcomes.flatMap((outcome) => (outcome.available ? [{ lapId: outcome.lapId, ...outcome.value }] : []));
  const clean = passes.filter(({ unclean }) => unclean.length === 0);
  const best = clean.reduce<(typeof clean)[number] | null>((fastest, pass) => (pass.seconds !== null && (!fastest || pass.seconds < fastest.seconds!) ? pass : fastest), null);
  const middle: Partial<Record<CornerPassMetric, number>> = {}, spread: Partial<Record<CornerPassMetric, number>> = {};
  for (const metric of cornerPassMetrics) {
    const values = clean.flatMap((pass) => pass[metric] ?? []);
    if (values.length === 0) continue;
    const digits = metric === "seconds" ? 3 : 1;
    middle[metric] = Number(median(values).toFixed(digits));
    spread[metric] = Number((Math.max(...values) - Math.min(...values)).toFixed(digits));
  }
  return {
    columns,
    rows: passes.map((pass) => [pass.lapId, pass.lapNumber, ...cornerPassMetrics.map((metric) => pass[metric]), pass.unclean.length === 0 ? true : pass.unclean.join(", ")]),
    summary: { cleanPasses: clean.length, best: best && { lapId: best.lapId, lapNumber: best.lapNumber, seconds: best.seconds }, median: middle, spread },
    missing: groupLapIds(passes.flatMap(({ lapId, missing }) => Object.entries(missing).map(([metric, reason]) => ({ lapId, metric, reason }))), ({ metric, reason }) => ({ metric, reason })),
    unavailable: groupLapIds(outcomes.flatMap((outcome) => (outcome.available ? [] : [outcome])), ({ reason }) => ({ reason })),
  };
}

export function createCompareCornerTool(dependencies: CompareCornerDependencies) {
  return createTool({
    id: "compare-corner-across-laps",
    description:
      "Compare one corner across 1-100 laps of one game and track in a single call. Use this instead of reading laps one by one when the driver asks how a corner varied, which lap took it best or how consistent it was. " +
      "Each row has seconds from corner start to corner end, entry, minimum and exit speed in speedUnit, brakingPointM (signed metres from corner entry where braking began: positive before entry, negative after), throttlePointM (metres after corner start where throttle passed 50% after the slowest point), and clean: true, or why the pass is not clean (reversing, stationary, pit). " +
      "Best, median and spread (highest minus lowest) use clean passes only. null means not measured; `missing` and `unavailable` say why.",
    inputSchema: z.object({
      corner: z.union([z.string().min(1).max(80), z.number().int().positive()]).describe("Corner name or number, e.g. 4, 'T4' or 'Eau Rouge'"),
      lapIds: z.array(z.number().int().positive()).min(1).max(100).describe("Internal lapIds, not lap numbers"),
    }),
    execute: async (input, ctx) => {
      const lapIds = [...new Set(input.lapIds)];
      for (const lapId of lapIds) assertLapInBoundScope(ctx?.requestContext, lapId);
      const reference = await getLapMetaById(lapIds[0]!);
      if (!reference?.gameId || !reference.trackId) return { available: false as const, reason: `Lap ${lapIds[0]} has no known game and track` };
      const { gameId, trackId } = reference;

      const corners = await resolveCorners(reference.id, trackId, gameId, dependencies);
      const matches = matchCorners(corners, String(input.corner));
      if (matches.length !== 1) {
        const reason = corners.length === 0 ? "No corners known for this track" : matches.length === 0 ? "Corner not found" : "More than one corner matches";
        return { available: false as const, reason, corners: (matches.length ? matches : corners).map(displayName) };
      }
      const [{ label, unit, start, end }] = matches as [NamedCorner];
      const previous = corners.filter((candidate) => candidate.start < start).sort((a, b) => b.end - a.end)[0];
      const corner: ComparedCorner = {
        label, unit, start, end, previousStart: previous?.start, previousEnd: previous?.end,
        touchesNext: corners.some((candidate) => candidate.start === end),
      };
      const speedUnit = loadSettings().unit === "metric" ? "kmh" as const : "mph" as const;
      const assumedLapMetres = getTrackLengthMeters(gameId, trackId) ?? TYPICAL_LAP_METRES;
      const outcomes = await runLapRangeJob(cornerPassJob, {
        lapIds,
        range: cornerPassRange(corner, assumedLapMetres),
        params: { gameId, trackId, corner, speedUnit, assumedLapMetres },
        signal: ctx?.abortSignal,
      });
      return { available: true as const, corner: displayName(matches[0]!), speedUnit, ...summarize(rejectPartialLaps(outcomes)) };
    },
  });
}

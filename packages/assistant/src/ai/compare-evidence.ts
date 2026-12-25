import { createTool } from "@mastra/core/tools";
import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { z } from "zod";
import { compareLaps, prepareComparisonAlignmentIndex } from "@raceiq/backend-core/lap-analysis/comparison";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { lineCuesAvailable, measuredCornerCues, type CornerCue } from "./compare-corner-cues";
import { cornerInstruction } from "./compare-cue-copy";
import { computeStatsRange, scanRecordedLap, steerScaleFor } from "@raceiq/backend-core/lap-analysis/metrics";
import { segmentPromptNames } from "@raceiq/shared/racing/tracks/segment-label";
import { fallbackSegments, type LapInfo, type PromptSegment } from "./inputs-compare-prompt";
import { compareCopy } from "./compare-evidence-copy";

const metrics = ["fullThrottleDistancePct", "brakeOnM", "brakeReleaseM", "minSpeed", "meanAbsSteerPct"] as const;
type Metric = typeof metrics[number];
type Measurement = { A: number | null; B: number | null; aMinusB: number | null };
type Identity = { id: number; lapNumber: number };
interface Evidence {
  pair: { A: Identity; B: Identity; seconds: Measurement; faster: "A" | "B" | null; target: "A" | "B"; speedUnit: string; segments: { name: string; secondsAMinusB: number | null }[] };
  rows: { name: string; type: PromptSegment["type"]; timing: Measurement; facts: Record<Metric, Measurement>; cue: CornerCue | null; cues?: Record<CornerCue["kind"], CornerCue | null>; coastAfterBrake?: true }[];
}
export const compareTask = "Read read_compare_pair then read_compare_segments for all segments. Rank up to five measured coaching cues by segment name from the selected pair only. For coastAfterBrake rows, translate these two fixed statements into the requested language: coastObservation: 'You coasted after releasing the brake, then reapplied throttle while turning.' repeatMarker: 'Keep the same brake marker and check whether the coast repeats.' Do not add directions, distances or claims of lost time. Code applies each statement only where supported.";
const round = (n: number, digits: number) => Number(n.toFixed(digits));
function measurement(a: number | null, b: number | null, digits: number) {
  const A = a !== null && Number.isFinite(a) ? round(a, digits) : null;
  const B = b !== null && Number.isFinite(b) ? round(b, digits) : null;
  return { A, B, aMinusB: A === null || B === null ? null : round(A - B, digits) };
}

type Lap = Pick<LapInfo, "gameId" | "lapTime" | "lapNumber"> & { id: number; telemetry: TelemetryPacket[]; source?: string | null };
export function coastAfterBrakeCorners(lap: Pick<Lap, "gameId" | "telemetry">, segments: readonly PromptSegment[]) {
  const hits = new Set<number>();
  const packets = lap.telemetry;
  if (!lap.gameId || packets.length < 2 || !segments.length) return hits;
  const start = packets[0].DistanceTraveled, span = packets[packets.length - 1].DistanceTraveled - start;
  if (!(span > 0)) return hits;
  const event = scanRecordedLap(packets, lap.gameId, null).insights.find(i => i.id === "driving-early-braking");
  for (const index of event?.frameIndices ?? []) {
    const frac = (packets[index].DistanceTraveled - start) / span;
    const corner = segments.find(s => s.type === "corner" && frac >= s.startFrac && frac < s.endFrac);
    if (corner) hits.add(corner.startFrac);
  }
  return hits;
}

/** Lap clock or speed where the car reaches `distance`, between packet `index` and the one before it. */
export function valueAtDistance(packets: readonly TelemetryPacket[], lapClock: ArrayLike<number>, distance: number, index: number, field: "CurrentLap" | "Speed"): number {
  const value = (at: number) => field === "CurrentLap" ? lapClock[at]! : packets[at].Speed;
  const before = Math.max(0, index - 1), a = packets[before], b = packets[index];
  if (b.DistanceTraveled === distance) return value(index);
  if (!(a.DistanceTraveled <= distance && distance < b.DistanceTraveled && lapClock[before]! <= lapClock[index]!)) return NaN;
  return value(before) + (value(index) - value(before)) * (distance - a.DistanceTraveled) / (b.DistanceTraveled - a.DistanceTraveled);
}

export function cornerPassage(packets: TelemetryPacket[], segment: PromptSegment, lapClock: ArrayLike<number>) {
  if (packets.length < 2) return null;
  const start = packets[0].DistanceTraveled, span = packets[packets.length - 1].DistanceTraveled - start;
  if (!(span > 0)) return null;
  function sampleAt(frac: number, field: "CurrentLap" | "Speed") {
    const d = start + frac * span;
    let lo = 0, hi = packets.length - 1;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (packets[mid].DistanceTraveled < d) lo = mid + 1; else hi = mid; }
    return valueAtDistance(packets, lapClock, d, lo, field);
  }
  const seconds = round(sampleAt(segment.endFrac, "CurrentLap") - sampleAt(segment.startFrac, "CurrentLap"), 3);
  if (!(seconds > 0 && Number.isFinite(seconds))) return null;
  const speed = sampleAt(segment.endFrac, "Speed");
  return { seconds, exitKmh: Number.isFinite(speed) && speed >= 0 ? round(speed * 3.6, 1) : null };
}
export function compareEvidence(a: Lap, b: Lap, segments: PromptSegment[], imperial: boolean, coaching?: { target: "A"; coastCorners: ReadonlySet<number> }): Evidence {
  const [first, second] = a.id < b.id ? [a, b] : [b, a];
  const alignmentIndex = prepareComparisonAlignmentIndex(first.telemetry, second.telemetry);
  const comparison = compareLaps(first.telemetry, second.telemetry, [], { alignmentIndex });
  const roster = segments.length ? segments : fallbackSegments(8);
  const names = segmentPromptNames(roster);
  const { distances } = comparison;
  const lapA = first === a ? comparison.lapA : comparison.lapB;
  const lapB = first === a ? comparison.lapB : comparison.lapA;
  const targetA = coaching?.target === "A" || a.lapTime > b.lapTime;
  const coastCorners = coaching ? coaching.coastCorners : coastAfterBrakeCorners(targetA ? a : b, segments);
  let previousCornerEnd = 0;
  let clockA: Float64Array | undefined, clockB: Float64Array | undefined;
  const start = distances[0], span = distances[distances.length - 1] - start;
  const scales = [steerScaleFor(a.gameId), steerScaleFor(b.gameId)] as const;
  const rows = roster.flatMap((segment, index) => {
    const from = start + segment.startFrac * span, until = start + segment.endFrac * span;
    const lowerBound = (distance: number) => { let lo = 0, hi = distances.length; while (lo < hi) { const mid = (lo + hi) >>> 1; if (distances[mid] < distance) lo = mid + 1; else hi = mid; } return lo; };
    const lo = lowerBound(from), hi = lowerBound(until);
    if (hi - lo < 2) return [];
    const [x, y] = [lapA, lapB].map((lap, i) => computeStatsRange(lap.throttle, lap.brake, lap.steer, lap.speed, distances, lo, hi, scales[i]));
    const ta = lapA.elapsedTime[hi - 1] - lapA.elapsedTime[lo], tb = lapB.elapsedTime[hi - 1] - lapB.elapsedTime[lo];
    const speedScale = imperial ? 1 / 1.609344 : 1;
    const coast = coastCorners?.has(segment.startFrac);
    const [cornerA, cornerB] = coast && !(ta > 0 && tb > 0) ? [cornerPassage(a.telemetry, segment, clockA ??= lapClockSeconds(a.telemetry))?.seconds ?? 0, cornerPassage(b.telemetry, segment, clockB ??= lapClockSeconds(b.telemetry))?.seconds ?? 0] : [ta, tb];
    const quickerCorner = cornerA > 0 && cornerB > 0 && (targetA ? cornerA > cornerB : cornerB > cornerA);
    let cue: CornerCue | null = null, cues: Record<CornerCue["kind"], CornerCue | null> | undefined;
    if (segment.type === "corner" && (coaching || a.lapTime !== b.lapTime)) {
      const approach = Math.max(previousCornerEnd, lowerBound(from - 80));
      const candidates = measuredCornerCues(targetA ? lapA : lapB, targetA ? lapB : lapA, distances, lo, hi, approach, alignmentIndex.worldProjected === true && lineCuesAvailable(a, b));
      const strength = (c: CornerCue) => Math.abs(c.changeM) / (c.kind === "brake" ? 2 : 0.5);
      const pick = (kind?: CornerCue["kind"]) => {
        let best: CornerCue | null = null;
        for (const candidate of candidates) {
          if (kind && candidate.kind !== kind) continue;
          if (coast && candidate.kind === "brake") {
            if (quickerCorner) best = candidate;
            break;
          }
          if (!best || strength(candidate) > strength(best)) best = candidate;
        }
        return best;
      };
      cue = pick();
      if (coaching) cues = { brake: pick("brake"), line: pick("line") };
      previousCornerEnd = hi;
    }
    return [{ name: names[index], type: segment.type, cue, ...(cues ? { cues } : {}), ...(coast ? { coastAfterBrake: true as const } : {}), timing: measurement(ta > 0 ? ta : null, tb > 0 ? tb : null, 3), facts: {
      fullThrottleDistancePct: measurement(x.fullThrottlePctDist * 100, y.fullThrottlePctDist * 100, 1), brakeOnM: measurement(x.brakeOnDist, y.brakeOnDist, 0),
      brakeReleaseM: measurement(x.brakeOffDist, y.brakeOffDist, 0), minSpeed: measurement(x.minSpeed * speedScale, y.minSpeed * speedScale, 1), meanAbsSteerPct: measurement(x.steerAbsAvg * 100, y.steerAbsAvg * 100, 1),
    } }];
  });
  if (!rows.length) throw Error("No comparable segment telemetry");
  const lapTime = measurement(a.lapTime, b.lapTime, 3);
  if (lapTime.aMinusB === null || a.lapTime <= 0 || b.lapTime <= 0) throw Error("No comparable lap times");
  const faster = lapTime.aMinusB < 0 ? "A" : lapTime.aMinusB > 0 ? "B" : null;
  const pair: Evidence["pair"] = { A: { id: a.id, lapNumber: a.lapNumber }, B: { id: b.id, lapNumber: b.lapNumber }, seconds: lapTime, faster, target: targetA ? "A" : "B", speedUnit: imperial ? "mph" : "km/h", segments: rows.map(row => ({ name: row.name, secondsAMinusB: row.timing.aMinusB })) };
  return { pair, rows };
}

export function compareEvidenceSession(evidence: Evidence) {
  const focusSchema = z.object({
    focus: z.array(z.enum(evidence.rows.map(row => row.name), { error: "Unknown focus segment in selected pair" })).max(5),
    coastObservation: z.string().optional(),
    repeatMarker: z.string().optional(),
  });
  let pairRead = false;
  const retrieved = new Set<string>();
  const tools = {
    read_compare_pair: createTool({ id: "read_compare_pair", description: "Read this request's ordered lap IDs, measured winner, signed gap and segment timing availability. Null timing cannot locate time loss.", inputSchema: z.object({}), execute: async () => { pairRead = true; return evidence.pair; } }),
    read_compare_segments: createTool({ id: "read_compare_segments", description: "Read measured A/B inputs and signed differences for named segments. Pass an empty names list for the complete segment report. Brake locations are first and last braking samples, not inferred recovery points.", inputSchema: z.object({ names: z.array(z.string()) }), execute: async ({ names }) => {
      if (!pairRead) throw Error("Read the pair first");
      const wanted = new Set(names), rows = names.length ? evidence.rows.filter(row => wanted.has(row.name)) : evidence.rows;
      if (names.length && rows.length !== wanted.size) throw Error("Unknown segment in selected pair");
      for (const row of rows) retrieved.add(row.name);
      return rows;
    } }),
  };
  function render(input: unknown, language: string) {
    if (!pairRead || retrieved.size !== evidence.rows.length) throw Error("Comparison missing retrieved segment evidence");
    const { focus, coastObservation, repeatMarker } = focusSchema.parse(input);
    const { pair, rows } = evidence, t = compareCopy(language);
    const labels = { fullThrottleDistancePct: t[0], brakeOnM: t[1], brakeReleaseM: t[2], minSpeed: t[3], meanAbsSteerPct: t[4] };
    const units = { fullThrottleDistancePct: "%", brakeOnM: "m", brakeReleaseM: "m", minSpeed: pair.speedUnit, meanAbsSteerPct: "%" };
    const { target } = pair, reference = target === "A" ? "B" : "A";
    const coaching = [] as {tip: string; detail: string; targetLap: "A" | "B"}[];
    const segments = rows.map(row => {
      function fact(key: Metric) {
        const m = row.facts[key], unit = units[key];
        const number = (v: number | null) => v === null ? "—" : `${v} ${unit}`;
        const delta = m.aMinusB === null ? "" : ` (A−B: ${m.aMinusB > 0 ? "+" : ""}${m.aMinusB} ${unit === "%" ? "pp" : unit})`;
        return `${labels[key]}: A ${number(m.A)}, B ${number(m.B)}${delta}`;
      }
      const cue = pair.faster ? row.cue : null;
      const marker = cue ? cornerInstruction(row.name, cue, language) : t[8];
      const prose = row.coastAfterBrake && pair.faster && (cue?.kind === "brake" || !cue)
        ? [coastObservation, cue ? marker : repeatMarker].filter(Boolean).join(" ") || marker : marker;
      const provenance = cue ? `${target}→${reference} @ ${cue.atM} m: Δ ${cue.changeM > 0 ? "+" : ""}${cue.changeM} m` : row.coastAfterBrake && pair.faster ? `${target}: ${row.name}` : "";
      const action = provenance ? `${prose} [${provenance}]` : prose;
      if (cue || (row.coastAfterBrake && pair.faster)) coaching.push({ tip: row.name, detail: action, targetLap: target });
      return { name: row.name, type: row.type, ...(row.timing.aMinusB === null ? {} : { deltaSeconds: row.timing.aMinusB }), brake: `${fact("brakeOnM")}; ${fact("brakeReleaseM")}`, steering: fact("meanAbsSteerPct"), throttle: `${fact("fullThrottleDistancePct")}; ${fact("minSpeed")}`, action, severity: cue ? "moderate" : "minor" };
    });
    const rank = (name: string) => { const i = focus.indexOf(name); return i < 0 ? Infinity : i; };
    coaching.sort((a, b) => rank(a.tip) - rank(b.tip));
    const result = pair.faster ? `Lap ${pair.faster} ${t[6]}: ${Math.abs(pair.seconds.aMinusB!)} s.` : `A = B.`;
    return { verdict: `${result} A: ${pair.seconds.A} s; B: ${pair.seconds.B} s.${rows.some(row => row.timing.aMinusB === null) ? ` ${t[7]}` : ""}`, segments, coaching };
  }
  return { tools, render, focusSchema };
}

export const compareEvidenceKey = "raceiq.compareEvidenceTools";

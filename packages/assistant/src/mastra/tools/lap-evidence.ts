import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { projectRacingLinePacket } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-advanced";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { resolveRacingLineReference } from "@raceiq/backend-core/lap-analysis/insights";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import type { TelemetryFrameView } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { resolveScopedLap } from "./lap-scope";

const lapId = z.number().int().positive().optional();
const fraction = z.number().min(0).max(1);
const packet = z.number().int().nonnegative();
const range = z.object({ start: fraction, end: fraction });
const channels = ["motion.speed", "inputs.brake", "inputs.accel", "inputs.steer", "inputs.gear"] as const;
const contains = (value: number, start: number, end: number) => start <= end ? value >= start && value <= end : value >= start || value <= end;
type Lap = NonNullable<Awaited<ReturnType<typeof getLapById>>>;

async function load(context: object | undefined, id: number | undefined) {
  const lap = await getLapById(resolveScopedLap(context, id));
  if (!lap?.telemetry.length || !lap.gameId) throw new Error("Recorded lap telemetry unavailable.");
  return lap;
}

export function lapChannelReader(lap: Lap, selected: readonly TelemetryVariableId[]) {
  const resolver = compileTelemetryResolver({ simulator: lap.gameId!, requested: ["timing.lap-fraction" as const, ...selected].map(semanticId => ({ semanticId })) });
  const progress = resolver.slot("timing.lap-fraction");
  let frame: TelemetryFrameView | undefined;
  return { slots: selected.map(id => resolver.slot(id)), read(index: number) {
    const sample = lap.telemetry[index];
    frame = resolver.createFrameView(sample, { timestamp: { domain: "session", milliseconds: sample.TimestampMS }, updateSequence: BigInt(index) }, frame);
    const spline = lap.gameId === "ac-evo" && sample.acc && "normalizedCarPosition" in sample.acc
      ? sample.acc.normalizedCarPosition : undefined;
    const value = typeof spline === "number" && Number.isFinite(spline) && spline >= 0 && spline <= 1
      ? spline : frame.readNumber(progress);
    return { frame, fraction: value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null };
  } };
}

type ReportAlert = { id: string; frameIndices: readonly number[]; occurrencePackets?: readonly number[] };
const reportLaps = new WeakMap<object, { lap: Lap; alerts: readonly ReportAlert[] }>();

export function bindReportLap<T extends object>(context: T, lap: Lap, alerts: readonly ReportAlert[]): T {
  reportLaps.set(context, { lap, alerts });
  return context;
}

export const reportWindowsTool = createTool({
  id: "read-report-windows",
  description: "Optional batch: inclusive fraction ranges (start>end wraps), or specific alert occurrences by alert key and one-based ordinal. Returns original packet, fraction and selected channels. Speed m/s; pedals 0–255. Set racingLine for signed lateral evidence at occurrences, or excursion summaries if no occurrence requested.",
  inputSchema: z.object({ ranges: z.array(range).max(4).optional(), occurrences: z.array(z.object({ alert: z.string(), ordinal: z.number().int().positive() })).max(4).optional(), racingLine: z.boolean().optional(), channels: z.array(z.enum(channels)).max(channels.length) }),
  execute: async (input, ctx) => {
    const context = ctx?.requestContext;
    const report = context && reportLaps.get(context);
    if (!report || resolveScopedLap(context, undefined) !== report.lap.id) throw new Error("No report lap in this request.");
    const { lap, alerts } = report;
    const ranges = input.ranges ?? [];
    const read = lapChannelReader(lap, input.channels);
    const occurrences = input.occurrences?.map(({ alert, ordinal }) => {
      const finding = alerts.find(item => `alert-${item.id}` === alert);
      const index = (finding?.occurrencePackets ?? finding?.frameIndices)?.[ordinal - 1];
      if (index === undefined || !lap.telemetry[index]) return { alert, ordinal, available: false };
      const row = read.read(index);
      return { alert, ordinal, available: true, packet: index, fraction: row.fraction, values: read.slots.map(slot => row.frame.readNumber(slot) ?? null), line: input.racingLine ? racingLineEvidence(lap, { packet: index }) : undefined };
    });
    const bins = ranges.map(() => Array.from({ length: 4 }, () => ({ first: -1, last: -1 })));
    for (let i = 0; ranges.length && i < lap.telemetry.length; i++) {
      const f = read.read(i).fraction;
      if (f === null) continue;
      for (const [j, { start, end }] of ranges.entries()) {
        if (!contains(f, start, end)) continue;
        const width = end >= start ? end - start : end + 1 - start;
        const offset = f >= start ? f - start : f + 1 - start;
        const bin = bins[j][width ? Math.min(3, Math.floor(4 * offset / width)) : 0];
        if (bin.first < 0) bin.first = i;
        bin.last = i;
      }
    }
    return { channels: input.channels, occurrences, line: input.racingLine && !occurrences?.length ? racingLineEvidence(lap, {}) : undefined, windows: bins.map(group => [...new Set(group.flatMap(b => [b.first, b.last]))].filter(i => i >= 0).sort((a, b) => a - b).map(i => {
      const row = read.read(i);
      return { packet: i, fraction: row.fraction, values: read.slots.map(slot => row.frame.readNumber(slot) ?? null) };
    })) };
  },
});

const windowTool = createTool({
  id: "get-lap-window",
  description: "Read an exact zero-based packet OR an inclusive track fraction range (start > end wraps). If asked for a packet, look it up directly even without racing-line data; never assign samples from a different fraction to it. Choose speed m/s, brake and accel (throttle) 0–255, steer -128–127, or gear index. Values follow requested channel order, null means unavailable. Fraction ranges paginate in packet order via nextPacket.",
  inputSchema: z.object({ lapId, range: range.optional(), packet: packet.optional(), channels: z.array(z.enum(channels)).min(1).max(channels.length), fromPacket: packet.default(0) }),
  execute: async (input, ctx) => {
    const lap = await load(ctx?.requestContext, input.lapId);
    const read = lapChannelReader(lap, input.channels);
    if ((input.packet === undefined) === (input.range === undefined)) throw new Error("Specify either packet or range.");
    if (input.packet !== undefined) {
      if (input.packet >= lap.telemetry.length) return { available: false, reason: "Packet outside lap", lapId: lap.id };
      const row = read.read(input.packet);
      return { available: true, lapId: lap.id, channels: input.channels, samples: [{ packet: input.packet, fraction: row.fraction, values: read.slots.map(slot => row.frame.readNumber(slot) ?? null) }], nextPacket: null };
    }
    const selection = input.range!;
    const samples: { packet: number; fraction: number; values: (number | null)[] }[] = [];
    let located = false;
    for (let i = input.fromPacket; i < lap.telemetry.length; i++) {
      const row = read.read(i);
      if (row.fraction === null) continue;
      located = true;
      if (!contains(row.fraction, selection.start, selection.end)) continue;
      if (samples.length === 32) return { available: true, lapId: lap.id, channels: input.channels, samples, nextPacket: i };
      samples.push({ packet: i, fraction: row.fraction, values: read.slots.map(slot => row.frame.readNumber(slot) ?? null) });
    }
    return { available: located, reason: located ? undefined : "No measured track fractions in remaining packets", lapId: lap.id, channels: input.channels, samples, nextPacket: null };
  },
});

type Location = { packet: number; fraction: number; offsetM: number; side: string };
type Span = { start: Location; peak: Location; end: Location };
export function racingLineEvidence(lap: Lap, input: { packet?: number; range?: { start: number; end: number } }) {
    if (lap.source === "motec") return { available: false, reason: "Imported positions are dead-reckoned", lapId: lap.id };
    const reference = resolveRacingLineReference(lap.gameId!, lap.trackId);
    if (reference.source !== "track-data") return { available: false, reason: reference.reason, lapId: lap.id };
    if (input.packet !== undefined && input.packet >= lap.telemetry.length) return { available: false, reason: "Packet outside lap", lapId: lap.id };
    const read = lapChannelReader(lap, []);
    const spans: Span[] = [];
    const samples: Location[] = [];
    let first: Location | undefined, last: Location | undefined, min: Location | undefined, max: Location | undefined, groupSize = 0;
    const signed = (p: Location) => p.side === "left" ? -p.offsetM : p.offsetM;
    const flush = () => {
      if (!first || !last || !min || !max) return;
      if (groupSize <= 2) samples.push(min.offsetM >= max.offsetM ? min : max);
      else {
        const a = min === max ? first : min, b = min === max ? last : max;
        samples.push(a.packet < b.packet ? a : b, a.packet < b.packet ? b : a);
      }
      groupSize = 0;
    };
    let segment = -1, matched = 0, spanCount = 0, run = 0, previous = -2;
    let active: Span | undefined;
    const finish = () => {
      if (!active) return;
      spanCount++;
      spans.push(active);
      active = undefined;
    };
    for (let i = 0; i <= (input.packet ?? lap.telemetry.length - 1); i++) {
      const point = projectRacingLinePacket(lap.telemetry[i], reference.points, segment);
      segment = point.segment;
      if (input.packet !== undefined && input.packet !== i) continue;
      const f = read.read(i).fraction;
      if (point.signedLateral === undefined || f === null || (input.range && !contains(f, input.range.start, input.range.end))) { finish(); continue; }
      matched++;
      const distance = Math.abs(point.signedLateral);
      const location = { packet: i, fraction: f, offsetM: distance, side: point.signedLateral === 0 ? "on-line" : point.signedLateral > 0 ? "right" : "left", run };
      if (input.packet !== undefined) return { available: true, lapId: lap.id, source: reference.source, location };
      if (input.range) {
        if (previous !== i - 1) run++;
        previous = i;
        location.run = run;
        if (!groupSize) first = min = max = location;
        last = location;
        if (signed(location) < signed(min!)) min = location;
        if (signed(location) > signed(max!)) max = location;
        if (++groupSize === 4) flush();
        continue;
      }
      if (distance < 1) { finish(); continue; }
      if (active?.end.side !== location.side) finish();
      if (!active) active = { start: location, peak: location, end: location };
      else { active.end = location; if (distance > active.peak.offsetM) active.peak = location; }
    }
    finish();
    const coverage = { available: matched > 0, reason: matched ? undefined : "No reliable position and track fraction in selection", lapId: lap.id, source: reference.source, matchedPackets: matched };
    if (input.range) {
      if (groupSize) flush();
      return { ...coverage, samples };
    }
    return { ...coverage, spanCount, columns: ["startFraction", "endFraction", "peakSignedMetresRight", "peakPacket"], excursions: spans.map(s => [Number(s.start.fraction.toFixed(5)), Number(s.end.fraction.toFixed(5)), Number(signed(s.peak).toFixed(2)), s.peak.packet]) };
}

const lineTool = createTool({
  id: "get-racing-line-delta",
  description: "Lateral distance from measured racing line, never seconds lost. Default: separate same-side excursions ≥1 m. Range: half the matched native points, rounded up; keeps signed extrema in groups of four. Request narrow ranges; different runs have a gap, never interpolate. Packet: exact measurement. Positive signed offset is right.",
  inputSchema: z.object({ lapId, range: range.optional(), packet: packet.optional() }),
  execute: async (input, ctx) => racingLineEvidence(await load(ctx?.requestContext, input.lapId), input),
});

export const lapEvidenceTools = { get_racing_line_delta: lineTool, get_lap_window: windowTool };

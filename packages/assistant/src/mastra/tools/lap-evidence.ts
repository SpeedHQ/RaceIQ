import { driverInputs } from "../../ai/driver-inputs";
import { carriedLapFrames, type CarriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { projectRacingLinePacket } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-advanced";
import type { LapRange } from "@raceiq/backend-core/db/lap-range";
import { getLapSliceSource, readLapRange } from "@raceiq/backend-core/db/lap-range-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { compareLapToCachedRacingLine, getPersonalRacingLine } from "@raceiq/backend-core/racing-line/service";
import { compareLapToLine } from "@raceiq/backend-core/racing-line/compare";
import { loadGeneratedRacingLineReference, resolveMinimumCurvatureRacingLineReference, resolveRacingLineReference } from "@raceiq/backend-core/lap-analysis/insights";
import { RACING_LINE_SEMANTIC_ID, type RacingLineReference } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { LapCornerComparison } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import type { TelemetryFrameView } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { channelIds, listChannelsTool, selectChannels } from "./lap-channels";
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
  const reader = packetChannelReader(lap.gameId!, carriedLapFrames(lap.telemetry), selected);
  return { slots: reader.slots, read: (index: number) => reader.read(lap.telemetry[index], index) };
}

/** `index` is the packet's number in the whole lap, also when only a part of the lap is loaded. */
function packetChannelReader(gameId: NonNullable<Lap["gameId"]>, carried: CarriedLapFrames | null, selected: readonly TelemetryVariableId[]) {
  const resolver = compileTelemetryResolver({ simulator: gameId, requested: ["timing.lap-fraction" as const, ...selected].map(semanticId => ({ semanticId })) });
  const progress = resolver.slot("timing.lap-fraction");
  let frame: TelemetryFrameView | undefined;
  return { slots: selected.map(id => resolver.slot(id)), read(sample: TelemetryPacket, index: number) {
    const milliseconds = carried && index < carried.count && sample.extendedRaceIQ?.frameTimeMs === undefined ? (sample.CurrentLap - carried.lineClock) * 1000 : sample.TimestampMS;
    frame = resolver.createFrameView(sample, { timestamp: { domain: "session", milliseconds }, updateSequence: BigInt(index) }, frame);
    const value = frame.readNumber(progress);
    return { frame, fraction: value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null };
  } };
}

type ReportAlert = { id: string; frameIndices: readonly number[]; occurrencePackets: readonly number[] };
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
    const lineReference = input.racingLine ? resolveRacingLineReference(lap.gameId!, lap.trackId, await loadGeneratedRacingLineReference(lap.gameId!, lap.trackId, lap.carId)) : undefined;
    const ranges = input.ranges ?? [];
    const read = lapChannelReader(lap, input.channels);
    const occurrences = input.occurrences?.map(({ alert, ordinal }) => {
      const finding = alerts.find(item => `alert-${item.id}` === alert);
      const index = finding?.occurrencePackets[ordinal - 1];
      if (index === undefined || !lap.telemetry[index]) return { alert, ordinal, available: false };
      const row = read.read(index);
      return { alert, ordinal, available: true, packet: index, fraction: row.fraction, inputs: driverInputs(lap.telemetry[index]), values: read.slots.map(slot => row.frame.readNumber(slot) ?? null), line: input.racingLine ? racingLineEvidence(lap, { packet: index }, lineReference!) : undefined };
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
    return { channels: input.channels, occurrences, line: input.racingLine && !occurrences?.length ? racingLineEvidence(lap, {}, lineReference!) : undefined, windows: bins.map(group => [...new Set(group.flatMap(b => [b.first, b.last]))].filter(i => i >= 0).sort((a, b) => a - b).map(i => {
      const row = read.read(i);
      return { packet: i, fraction: row.fraction, inputs: driverInputs(lap.telemetry[i]), values: read.slots.map(slot => row.frame.readNumber(slot) ?? null) };
    })) };
  },
});

const metreRange = z.object({ start: z.number().nonnegative(), end: z.number().nonnegative() });
const windowInput = z.object({ lapId, referenceLapId: lapId, range: range.optional(), metres: metreRange.optional(), packet: packet.optional(), channels: channelIds.default([]), fromPacket: packet.default(0) });

type WindowInput = z.infer<typeof windowInput>;

interface LapView {
  readonly lap: Omit<Lap, "telemetry">;
  readonly packetCount: number;
  readonly firstDistance: number;
  readonly carried: CarriedLapFrames | null;
  readonly packets: readonly TelemetryPacket[];
  readonly runs: readonly { readonly firstPacketIndex: number; readonly packetCount: number }[];
  /** False when `packets` holds only the packets around the requested range. */
  readonly complete: boolean;
}

async function viewWholeLap(context: object | undefined, id: number | undefined): Promise<LapView> {
  const lap = await load(context, id);
  const packets = lap.telemetry;
  return { lap, packetCount: packets.length, firstDistance: packets[0].DistanceTraveled, carried: carriedLapFrames(packets), packets, runs: [{ firstPacketIndex: 0, packetCount: packets.length }], complete: true };
}

async function viewRange(context: object | undefined, id: number | undefined, input: WindowInput): Promise<LapView> {
  const lapId = resolveScopedLap(context, id);
  let wanted: LapRange | undefined = input.range && { axis: "fraction", ...input.range };
  if (input.metres) {
    const facts = (await getLapSliceSource(lapId))?.index.facts;
    if (facts?.axes.distance && facts.firstDistance !== null && facts.lastDistance !== null) {
      const lapMetres = facts.lastDistance - facts.firstDistance;
      wanted = { axis: "distance", start: input.metres.start / lapMetres, end: input.metres.end / lapMetres };
    }
  }
  if (!wanted) return viewWholeLap(context, id);
  const found = await readLapRange(lapId, wanted);
  if (!found?.facts.packetCount || !found.lap.gameId) throw new Error("Recorded lap telemetry unavailable.");
  const { lap, facts, packets, runs, axisAvailable } = found;
  return { lap, packetCount: facts.packetCount, firstDistance: facts.firstDistance ?? Number.NaN, carried: facts.carriedFrames, packets, runs, complete: !axisAvailable };
}

async function openWindow(context: object | undefined, id: number | undefined, input: WindowInput) {
  const view = await viewRange(context, id, input);
  const window = readWindow(view, input);
  // Only the whole lap tells whether positions exist after a cursor that is past the requested range.
  const undecided = !window.available && !view.complete && input.fromPacket < view.packetCount;
  return { view, window: undecided ? readWindow(await viewWholeLap(context, id), input) : window };
}

async function startsAtLine({ lap, packets, runs, carried }: LapView): Promise<boolean> {
  let first = runs[0]?.firstPacketIndex === 0 ? packets[0] : undefined;
  first ??= (await readLapRange(lap.id, { axis: "distance", start: 0, end: 0 }))?.packets[0];
  if (!first) return false;
  const start = first.CurrentLap - (carried?.lineClock ?? 0);
  return start >= 0 && start <= 0.1;
}

function readWindow({ lap, packets, runs, firstDistance: origin, carried, packetCount, complete }: LapView, input: WindowInput) {
  const selected = selectChannels(lap.gameId!, input.channels);
  const read = packetChannelReader(lap.gameId!, carried, selected.map((channel) => channel.id));
  const from = input.packet ?? input.fromPacket;
  const samples = [];
  let located = !complete && from === 0 && packetCount > 0;
  let offset = 0;
  for (const run of runs) {
    const firstOffset = offset - run.firstPacketIndex;
    offset += run.packetCount;
    for (let i = Math.max(from, run.firstPacketIndex); i < run.firstPacketIndex + run.packetCount; i++) {
      const p = packets[firstOffset + i];
      const row = read.read(p, i);
      const distance = p.DistanceTraveled - origin;
      if (input.range) {
        if (row.fraction === null) continue;
        located = true;
        if (!contains(row.fraction, input.range.start, input.range.end)) continue;
      } else if (input.metres) {
        if (!Number.isFinite(distance)) continue;
        located = true;
        if (distance < input.metres.start || distance > input.metres.end) continue;
      } else located = true;
      if (samples.length === 32) return { available: true, lapId: lap.id, channels: input.channels, samples, nextPacket: i };
      samples.push({ packet: i, fraction: row.fraction, lapM: Number.isFinite(distance) ? distance : null, inputs: driverInputs(p), values: read.slots.map((slot, i) => (selected[i]!.valueType === "number" && selected[i]!.shape === "scalar" ? row.frame.readNumber(slot) : row.frame.readValue<unknown>(slot)) ?? null) });
      if (input.packet !== undefined) break;
    }
  }
  return { available: located, reason: located ? undefined : input.packet !== undefined ? "Packet outside lap" : "No measured positions in remaining packets", lapId: lap.id, channels: input.channels, samples, nextPacket: null };
}

const windowTool = createTool({
  id: "get-lap-window",
  description: "Read exact packet, track fraction range (start>end wraps), or metres from first recorded packet. Every sample includes simultaneous native signed steering with unit, throttle and brake percentages; null means unavailable. Optional channels take any ids from list_channels, up to 12; motion.speed, inputs.brake, inputs.accel, inputs.steer and inputs.gear work in every game. For two laps use referenceLapId and the same track fraction window; compare by fraction, never by packet index. Each lap paginates independently: continue with its lapId and nextPacket as fromPacket.",
  inputSchema: windowInput,
  execute: async (input, ctx) => {
    if ([input.packet, input.range, input.metres].filter(s => s !== undefined).length !== 1) throw new Error("Specify exactly one packet, fraction range or metre range.");
    if (input.metres && input.metres.end < input.metres.start) throw new Error("Metre range end precedes start.");
    if (input.referenceLapId !== undefined && (input.packet !== undefined || input.fromPacket)) throw new Error("Paired windows require a shared position range without a packet cursor.");
    const { view, window: target } = await openWindow(ctx?.requestContext, input.lapId, input);
    if (input.referenceLapId === undefined) return target;
    const { view: refView, window: reference } = await openWindow(ctx?.requestContext, input.referenceLapId, input);
    const { lap } = view, { lap: ref } = refView;
    if (!lap.trackId || lap.trackId !== ref.trackId || lap.gameId !== ref.gameId) throw new Error("Paired laps must share game and track.");
    if (input.metres && !(await startsAtLine(view) && await startsAtLine(refView))) throw new Error("Recording-relative metres cannot align partial laps. Use measured track fractions.");
    return { ...target, reference };
  },
});

type Location = { packet: number; fraction: number; offsetM: number; side: string };
type Span = { start: Location; peak: Location; end: Location };
function racingLineEvidence(lap: Lap, input: { packet?: number; range?: { start: number; end: number } }, reference: RacingLineReference) {
    if (lap.source === "motec") return { available: false, reason: "Imported positions are dead-reckoned", lapId: lap.id };
    if (reference.source === "unavailable") return { available: false, reason: reference.reason, lapId: lap.id };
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

function lineTargetDeltas(corners: readonly LapCornerComparison[]) {
  return {
    units: "metres along lap, metres per second; driver value minus generated-line target: positive brake/throttle delta = later, positive speed delta = faster; null = no brake/full throttle in corner",
    columns: ["corner", "brakeDeltaM", "apexSpeedDeltaMps", "fullThrottleDeltaM", "wheelsOut"],
    corners: corners.map(c => [c.index, c.brakeDelta, c.apexSpeedDelta, c.fullThrottleDelta, c.wheelsOut]),
  };
}

async function generatedLineTargets(lap: Lap) {
  if (lap.source === "motec") return undefined;
  const comparison = await compareLapToCachedRacingLine(lap.id, lap.gameId!).catch(() => undefined);
  return comparison?.status === "ready" ? lineTargetDeltas(comparison.corners) : undefined;
}

const tenth = (value: number) => Math.round(value * 10) / 10;

async function personalLineEvidence(lap: Lap, input: { packet?: number; range?: { start: number; end: number } }) {
  if (lap.source === "motec") return { available: false, reason: "Imported positions are dead-reckoned", lapId: lap.id };
  if (!lap.trackId || !lap.carId) return { available: false, reason: "missing-track-or-car-identity", lapId: lap.id };
  const line = await getPersonalRacingLine(lap.gameId!, String(lap.trackId), String(lap.carId));
  if (line.status === "computing") return { available: false, reason: "computing", retryAfterMs: line.retryAfterMs, lapId: lap.id };
  if (line.status !== "ready") return { available: false, reason: `${line.status}: ${line.reason}`, lapId: lap.id };
  const lateral = racingLineEvidence(lap, input, { semanticId: RACING_LINE_SEMANTIC_ID, source: "generated", points: line.line.points.map(([x, z]) => ({ x, z })) });
  const comparison = compareLapToLine(line, { gameId: lap.gameId!, trackId: String(lap.trackId), telemetry: lap.telemetry });
  return {
    available: true,
    lapId: lap.id,
    source: "personal",
    lateral,
    predictedLapTimeS: Number(line.predictedLapTime.toFixed(3)),
    basisLapIds: line.basis.lapIds,
    targets: {
      units: "metres along line, metres per second",
      columns: ["corner", "brakeAtM", "apexAtM", "fullThrottleAtM", "entrySpeedMps", "apexSpeedMps"],
      corners: line.corners.map(c => [c.index, tenth(c.brakeAt), tenth(c.apexAt), tenth(c.fullThrottleAt), tenth(c.entrySpeed), tenth(c.apexSpeed)]),
    },
    generatedLineTargets: lineTargetDeltas(comparison.corners),
  };
}

const lineTool = createTool({
  id: "get-racing-line-delta",
  description: "Lateral distance from measured racing line, never seconds lost. Default: separate same-side excursions ≥1 m. Range: half the matched native points, rounded up; keeps signed extrema in groups of four. Request narrow ranges; different runs have a gap, never interpolate. Packet: exact measurement. Positive signed offset is right. reference: \"default\" uses the game's line, else the driver's personal line; \"minimum-curvature\" is the RaceIQ geometric line solved from the track edges (exists on every track with edges, even where the game ships a line); \"personal\" is the line generated from this driver's own laps in this car, its lateral evidence is under `lateral`, and it also returns per-corner brake, apex and full-throttle targets, predicted lap time and this lap's deltas to them. Compare references to separate line choice from execution. reason \"computing\" means the personal line is being built: retry after retryAfterMs.",
  inputSchema: z.object({ lapId, range: range.optional(), packet: packet.optional(), reference: z.enum(["default", "minimum-curvature", "personal"]).optional() }),
  execute: async (input, ctx) => {
    const lap = await load(ctx?.requestContext, input.lapId);
    if (input.reference === "minimum-curvature") return racingLineEvidence(lap, input, resolveMinimumCurvatureRacingLineReference(lap.gameId!, lap.trackId));
    if (input.reference === "personal") return personalLineEvidence(lap, input);
    const reference = resolveRacingLineReference(lap.gameId!, lap.trackId, await loadGeneratedRacingLineReference(lap.gameId!, lap.trackId, lap.carId));
    const evidence = racingLineEvidence(lap, input, reference);
    const targets = await generatedLineTargets(lap);
    return targets ? { ...evidence, generatedLineTargets: targets } : evidence;
  },
});

export const lapEvidenceTools = { get_racing_line_delta: lineTool, get_lap_window: windowTool, list_channels: listChannelsTool };

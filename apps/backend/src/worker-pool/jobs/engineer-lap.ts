import { LIVE_DYNAMICS_SEMANTIC_IDS, summariseCornerDynamics } from "@raceiq/analysis-core/racing/analysis/live-dynamics";
import type { SemanticMetricFrame } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { isWholeLap } from "@raceiq/shared/racing/lap-classification";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { loadAllTimeBestLap, type AllTimeBestLap } from "@raceiq/backend-core/live-strategy/engineer-all-time-best";
import { isPrivateChannel } from "@raceiq/backend-core/live-strategy/engineer-session-data";
import { reportedLapPosition } from "@raceiq/backend-core/live-strategy/input-markers";
import { createRawCaptureIdentity } from "@raceiq/backend-core/session-capture/identity";
import { readLiveLap } from "@raceiq/backend-core/session-capture/live-lap-reader";
import { queryLapTelemetryBySemanticId, resolveTelemetryReplay } from "@raceiq/backend-core/telemetry/replay";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { ENGINEER_TRACE_MAX_CHANNELS, ENGINEER_TRACE_MAX_SAMPLES, type EngineerDynamics, type EngineerLapTrace, type EngineerToolResult, type EngineerTraceChannel } from "@raceiq/shared/racing/live/engineer-questions";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { cornerPromptLabel, turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import { loadTrackSectorsFor } from "@raceiq/shared/racing/tracks/storage/meta";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { isSemanticMappedForGame, type TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/query";
import type { SemanticTelemetryReplay } from "@raceiq/shared/telemetry/replay/contracts";
import type { ResolvedValue, TelemetryFrameView } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { lmuSourceTimestamp, lmuTelemetryTimestamp } from "@raceiq/shared/telemetry/lmu-source-time";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { resolveLapSegments } from "../../tracks/corner-resolution";
import { engineerAllTimeBestJob, engineerDynamicsJob, engineerTraceJob, type AllTimeBestQuery, type EngineerDynamicsQuery, type EngineerLapSource, type EngineerTraceQuery } from "./engineer-lap-runner";

const getSharedTrackName = (trackId: string, gameId: GameId) => (tryGetServerGame(gameId) ?? tryGetGame(gameId))?.getSharedTrackName?.(trackId);

const MAX_OPTIONS = 5;
/** A lap whose first frame is later than this was joined part-way, so driven distance says nothing about position. */
const LAP_START_MAX_CLOCK_S = 2;
/** Distance counters can jump when the game places the car on the grid; a jump is not driving. */
const MAX_FRAME_DISTANCE_M = 200;

type Unavailable = { status: "unavailable"; reason: string };
const unavailable = (reason: string): Unavailable => ({ status: "unavailable", reason });

interface EngineerLap {
  gameId: GameId;
  trackId: string | null;
  lap: number;
  lapId: number | null;
  complete: boolean;
  valid: boolean;
  packets: readonly TelemetryPacket[];
  resolve(semanticIds: readonly string[]): Promise<SemanticTelemetryReplay | null>;
}

async function loadLap(source: EngineerLapSource): Promise<EngineerLap | Unavailable> {
  if (source.kind === "live") {
    const { snapshot } = source;
    const read = await readLiveLap(snapshot);
    if (read.status === "unavailable") return read;
    const { packets, frameCount, capture } = read;
    return {
      gameId: snapshot.gameId, trackId: source.trackId, lap: snapshot.lapNumber, lapId: null,
      complete: snapshot.complete, valid: source.valid, packets,
      resolve: async (semanticIds) => resolveTelemetryReplay(0, {
        id: 0, sessionId: snapshot.sessionId, createdAt: new Date(0).toISOString(), gameId: snapshot.gameId, source: null,
        rawFile: snapshot.path, carId: "", trackId: source.trackId ?? "", rawByteOffset: snapshot.ownedByteOffset,
        rawFrameCount: frameCount, captureFormatVersion: null,
      }, packets, semanticIds, snapshot.gameId === "iracing" ? createRawCaptureIdentity(capture, "identity") : undefined),
    };
  }
  const { lapId } = source;
  const lap = await getLapById(lapId);
  if (!lap || !lap.gameId) return unavailable("That lap is not recorded");
  if (lap.parseError || lap.telemetry.length === 0) return unavailable("The lap recording cannot be read");
  return {
    gameId: lap.gameId, trackId: lap.trackId, lap: lap.lapNumber, lapId, complete: true, valid: isWholeLap(lap), packets: lap.telemetry,
    resolve: (semanticIds) => queryLapTelemetryBySemanticId(lapId, semanticIds, { rawCaptureRequirement: "native-values" }),
  };
}

interface LapPositions {
  /** Lap fraction of each frame, 0..1. */
  fractions: (number | null)[];
  trackLengthM: number | null;
  /** Position comes from driven distance because the game reports none. */
  driven: boolean;
}

/** Lap fraction from driven distance; every frame is null when the distance cannot be tied to the start line. */
function drivenFractions(packets: readonly TelemetryPacket[], lapLengthM: number | null): (number | null)[] {
  const first = packets[0]!;
  if (!lapLengthM || first.CurrentLap > LAP_START_MAX_CLOCK_S) return packets.map(() => null);
  let drivenM = 0;
  let previousDistanceM = first.DistanceTraveled;
  return packets.map(({ DistanceTraveled }) => {
    const stepM = DistanceTraveled - previousDistanceM;
    previousDistanceM = DistanceTraveled;
    if (Math.abs(stepM) <= MAX_FRAME_DISTANCE_M) drivenM += stepM;
    const fraction = drivenM / lapLengthM;
    return Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : null;
  });
}

function f1LapPosition({ f1, DistanceTraveled }: TelemetryPacket): { positionM: number; trackLengthM: number } | null {
  return f1?.trackLength ? { positionM: DistanceTraveled, trackLengthM: f1.trackLength } : null;
}

function wrapFraction(fraction: number): number {
  if (fraction < 0) return fraction + 1;
  return fraction > 1 ? fraction - 1 : fraction;
}

function lapPositions({ packets, gameId, trackId }: EngineerLap): LapPositions {
  const mappedLengthM = trackId ? getTrackLengthMeters(gameId, trackId, getSharedTrackName(trackId, gameId)) : null;
  if (gameId === "fm-2023" || gameId === "acc" || gameId === "gt7") {
    return { fractions: drivenFractions(packets, mappedLengthM), trackLengthM: mappedLengthM, driven: true };
  }
  let trackLengthM = mappedLengthM;
  const fractions = packets.map((packet) => {
    const reported = gameId === "f1-2025" ? f1LapPosition(packet) : reportedLapPosition(packet, mappedLengthM ?? 0);
    if (!reported) return null;
    trackLengthM = reported.trackLengthM;
    const fraction = reported.positionM / reported.trackLengthM;
    return Number.isFinite(fraction) ? wrapFraction(fraction) : null;
  });
  return { fractions, trackLengthM, driven: false };
}

function lapCoverage(fractions: readonly (number | null)[]): number | null {
  let previous: number | null = null;
  let position = 0;
  let furthest = 0;
  for (const fraction of fractions) {
    if (fraction === null) continue;
    if (previous !== null) {
      const step = fraction - previous;
      position += step < -0.5 ? step + 1 : step > 0.5 ? step - 1 : step;
      furthest = Math.max(furthest, position);
    }
    previous = fraction;
  }
  return previous === null ? null : Math.round(Math.min(1, furthest) * 1000) / 1000;
}

const normalise = (text: string) => text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

interface FractionRange { start: number; end: number }
const inRange = ({ start, end }: FractionRange, fraction: number) =>
  start <= end ? fraction >= start && (fraction < end || (end >= 1 && fraction <= 1)) : fraction >= start || fraction < end;

type SectionSelection = { ranges: FractionRange[] } | { options: string[] } | Unavailable;

function selectSector({ trackId, gameId }: EngineerLap, sector: number): SectionSelection {
  const slug = trackId ? getSharedTrackName(trackId, gameId) : undefined;
  const sectors = slug ? loadTrackSectorsFor(slug, gameId) : undefined;
  if (!sectors) return unavailable("Sector positions are not available for this track");
  const bounds = [0, sectors.s1End, sectors.s2End, 1];
  return { ranges: [{ start: bounds[sector - 1]!, end: bounds[sector]! }] };
}

interface SectionEntry {
  segment: NamedSegment;
  /** Turn numbers; empty for a straight. */
  numbers: number[];
  label: string;
  names: string[];
}

const isCornerEntry = ({ segment }: SectionEntry) => segment.type === "corner";
const rangeOf = ({ segment }: SectionEntry): FractionRange => ({ start: segment.startFrac, end: segment.endFrac });

function sectionEntries(segments: readonly NamedSegment[]): SectionEntry[] {
  const numbered = segments.some((segment) => segment.number !== undefined);
  let corner = 0;
  const entryOf = (segment: NamedSegment, numbers: number[], label: string): SectionEntry => ({
    segment, numbers, label, names: [normalise(segment.name), normalise(label), normalise(segment.group ?? "")].filter(Boolean),
  });
  return segments.map((segment) => {
    if (segment.type !== "corner") return entryOf(segment, [], segment.name);
    corner++;
    const numbers = numbered ? turnNumbers(segment) : [corner];
    const named = /^(?:T\??|)$/.test(segment.name.trim()) ? "" : segment.name;
    return entryOf(segment, numbers, cornerPromptLabel(named, numbers));
  });
}

function selectLastCorner(entries: readonly SectionEntry[], fractions: readonly (number | null)[]): SectionSelection {
  const current = fractions.findLast((fraction) => fraction !== null);
  const corners = entries.filter(isCornerEntry);
  if (current == null || corners.length === 0) return unavailable("The last corner is not known");
  const since = (entry: SectionEntry) => inRange(rangeOf(entry), current) ? 0 : (current - entry.segment.endFrac + 1) % 1;
  return { ranges: [rangeOf(corners.reduce((best, entry) => since(entry) < since(best) ? entry : best))] };
}

/** Exact names first, then a turn number, or part of a name when no turn number was asked for. */
function matchEntries(entries: readonly SectionEntry[], query: string): SectionEntry[] {
  const exact = entries.filter(({ names }) => names.includes(query));
  if (exact.length > 0) return exact;
  const turn = /^(?:turn |corner |t ?)?(\d+)$/.exec(query);
  if (turn) return entries.filter(({ numbers }) => numbers.includes(Number(turn[1])));
  return query.length >= 3 ? entries.filter(({ names }) => names.some((name) => name.includes(query))) : [];
}

function selectSection(lap: EngineerLap, section: string, segments: readonly NamedSegment[], fractions: readonly (number | null)[]): SectionSelection {
  const query = normalise(section);
  const sector = /^(?:sector|s) ?([123])$/.exec(query);
  if (sector) return selectSector(lap, Number(sector[1]));
  const entries = sectionEntries(segments);
  if (entries.length === 0) return unavailable("No section positions are available for this track");
  if (query === "last corner") return selectLastCorner(entries, fractions);
  const matches = matchEntries(entries, query);
  const group = matches[0]?.segment.group;
  if (matches.length === 1 || (group !== undefined && matches.every(({ segment }) => segment.group === group))) {
    return { ranges: matches.map(rangeOf) };
  }
  const labels = (matches.length > 0 ? matches : entries.filter(isCornerEntry)).map(({ label }) => label);
  return { options: [...new Set(labels)].slice(0, MAX_OPTIONS) };
}

/** Everyday names whose catalog name differs. */
const CHANNEL_ALIASES: Readonly<Record<string, TelemetryVariableId>> = {
  throttle: "inputs.accel",
  accelerator: "inputs.accel",
  steering: "inputs.steer",
  rpm: "engine.current-engine-rpm",
  revs: "engine.current-engine-rpm",
};

const isTraceable = ({ id, shape, valueType, cardinality, ordering }: TelemetryVariableDefinition) =>
  !isPrivateChannel(id) && !id.startsWith("identity.") && (valueType === "number" || valueType === "boolean") &&
  (shape === "scalar" || (cardinality.kind === "fixed" && ordering?.length === cardinality.count));

type ChannelMatch = { variable: TelemetryVariableDefinition } | { options: string[] } | { missing: string };

function matchChannel(name: string, gameId: GameId): ChannelMatch {
  const query = normalise(name);
  const exactId = CHANNEL_ALIASES[query] ?? name.trim();
  const exact = TELEMETRY_CATALOG.variables.find(({ id }) => id === exactId);
  if (exact) {
    if (!isSemanticMappedForGame(exact.id, gameId)) return { missing: `${exact.label} is not provided by this game` };
    return isTraceable(exact) ? { variable: exact } : { missing: `${exact.label} is not a number that can be traced` };
  }
  const words = query.split(" ").filter(Boolean);
  if (words.length === 0) return { missing: "A channel name is empty" };
  const candidates = TELEMETRY_CATALOG.variables.filter(isTraceable);
  const tiers = [
    (variable: TelemetryVariableDefinition) => normalise(variable.label) === query,
    (variable: TelemetryVariableDefinition) => normalise(variable.id.slice(variable.id.lastIndexOf(".") + 1)) === query,
    (variable: TelemetryVariableDefinition) => {
      const text = normalise(`${variable.id} ${variable.label}`);
      return words.every((word) => text.includes(word));
    },
  ];
  let unprovided: TelemetryVariableDefinition | undefined;
  for (const matches of tiers) {
    const found = candidates.filter(matches);
    const mapped = found.filter(({ id }) => isSemanticMappedForGame(id, gameId));
    if (mapped.length === 1) return { variable: mapped[0]! };
    if (mapped.length > 1) return { options: mapped.slice(0, MAX_OPTIONS).map(({ id }) => id) };
    unprovided ??= found[0];
  }
  return { missing: unprovided ? `${unprovided.label} is not provided by this game` : `No channel is called "${name}"` };
}

function numberAt(value: unknown, element: number | null): number | null {
  const item = element === null ? value : Array.isArray(value) ? value[element] : undefined;
  if (typeof item === "boolean") return Number(item);
  return typeof item === "number" && Number.isFinite(item) ? item : null;
}

function traceChannel(
  variable: TelemetryVariableDefinition,
  element: number | null,
  slot: number,
  replay: SemanticTelemetryReplay,
  frames: readonly number[],
  clock: Float64Array,
  distanceAt: (frame: number) => number | null,
): EngineerTraceChannel | null {
  const usable: number[] = [];
  let min = Infinity, max = -Infinity, sum = 0;
  const valueAt = (frame: number) => numberAt(replay.envelopes[frame]?.values[slot]?.value, element);
  for (const frame of frames) {
    const value = valueAt(frame);
    if (value === null) continue;
    usable.push(frame);
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
  }
  if (usable.length === 0) return null;
  const count = Math.min(usable.length, ENGINEER_TRACE_MAX_SAMPLES);
  const samples = Array.from({ length: count }, (_, index) => {
    const frame = usable[count === 1 ? 0 : Math.round((index * (usable.length - 1)) / (count - 1))]!;
    return { distanceM: distanceAt(frame), timeS: clock[frame]!, value: valueAt(frame)! };
  });
  return {
    channel: element === null ? variable.id : `${variable.id}.${variable.ordering![element]}`,
    unit: variable.canonicalUnit || null, min, max, mean: sum / usable.length, samples,
  };
}

type Ambiguous = { status: "ambiguous"; options: string[] };

function matchChannels(names: readonly string[], gameId: GameId): { variables: TelemetryVariableDefinition[]; missing: string[] } | Ambiguous {
  const variables = new Map<string, TelemetryVariableDefinition>();
  const missing: string[] = [];
  for (const name of names) {
    const match = matchChannel(name, gameId);
    if ("options" in match) return { status: "ambiguous", options: match.options };
    if ("missing" in match) missing.push(match.missing);
    else variables.set(match.variable.id, match.variable);
  }
  return { variables: [...variables.values()], missing };
}

/** Indexes of the frames in the section, or of the whole lap when none is asked for. */
async function selectFrames(lap: EngineerLap, section: string | undefined, fractions: readonly (number | null)[]): Promise<{ frames: number[] } | Ambiguous | Unavailable> {
  const all = lap.packets.map((_, index) => index);
  if (!section?.trim()) return { frames: all };
  const selected = selectSection(lap, section, await resolveLapSegments(lap.trackId, lap.gameId), fractions);
  if ("status" in selected) return selected;
  if ("options" in selected) return { status: "ambiguous", options: selected.options };
  if (fractions.every((fraction) => fraction === null)) return unavailable("Track position is not available for this lap");
  const frames = all.filter((frame) => {
    const fraction = fractions[frame];
    return fraction != null && selected.ranges.some((range) => inRange(range, fraction));
  });
  return frames.length > 0 ? { frames } : unavailable(`Lap ${lap.lap} has no recording of that section yet`);
}

const elementsOf = ({ shape, ordering }: TelemetryVariableDefinition): (number | null)[] =>
  shape === "scalar" ? [null] : ordering!.map((_, index) => index);

async function traceLap(query: EngineerTraceQuery): Promise<EngineerToolResult<EngineerLapTrace>> {
  if (query.channels.length === 0 || query.channels.length > ENGINEER_TRACE_MAX_CHANNELS) {
    return unavailable(`Ask for 1 to ${ENGINEER_TRACE_MAX_CHANNELS} channels`);
  }
  const lap = await loadLap(query.source);
  if ("status" in lap) return lap;
  const matched = matchChannels(query.channels, lap.gameId);
  if ("status" in matched) return matched;
  const { variables, missing: limitations } = matched;
  if (variables.length === 0) return unavailable(limitations.join(". "));

  const { fractions, trackLengthM, driven } = lapPositions(lap);
  const selected = await selectFrames(lap, query.section, fractions);
  if ("status" in selected) return selected;

  const replay = await lap.resolve(variables.map(({ id }) => id));
  if (!replay) return unavailable("The lap recording cannot be read");
  const clock = lapClockSeconds(lap.packets);
  const distanceAt = (frame: number) => fractions[frame] == null || trackLengthM === null ? null : fractions[frame]! * trackLengthM;
  const channels: EngineerTraceChannel[] = [];
  for (const [slot, variable] of variables.entries()) {
    const traced = elementsOf(variable).map((element) => traceChannel(variable, element, slot, replay, selected.frames, clock, distanceAt)).filter((channel) => channel !== null);
    if (traced.length === 0) limitations.push(`${variable.label} was not recorded in this lap`);
    channels.push(...traced);
  }
  if (channels.length === 0) return unavailable(limitations.join(". "));
  const coverage = lapCoverage(fractions);
  if (!lap.complete) limitations.push(`Lap ${lap.lap} is unfinished`);
  if (driven && coverage !== null) limitations.push("Track position is calculated from distance driven");
  return {
    status: "ok", asOfLap: lap.lap, limitations,
    data: { lap: lap.lap, lapId: lap.lapId, complete: lap.complete, coverage, channels },
  };
}

function dynamicsFrameReader(gameId: GameId): (packet: TelemetryPacket) => SemanticMetricFrame {
  const resolver = compileTelemetryResolver({ simulator: gameId, requested: LIVE_DYNAMICS_SEMANTIC_IDS.map((semanticId) => ({ semanticId })) });
  const slots = LIVE_DYNAMICS_SEMANTIC_IDS.map((semanticId) => resolver.slot(semanticId));
  const values: Record<string, unknown> = {};
  const states: Record<string, string | undefined> = {};
  const resolved: ResolvedValue<unknown>[] = [];
  let view: TelemetryFrameView | undefined;
  let updateSequence = 0n;
  return (packet) => {
    const timestamp = (gameId === "lmu" ? lmuTelemetryTimestamp(packet) : undefined) ?? { domain: "session" as const, milliseconds: packet.TimestampMS };
    view = resolver.createFrameView(packet, { timestamp, updateSequence: updateSequence++ }, view, gameId === "lmu" ? lmuSourceTimestamp : undefined);
    const results = view.resolveMany(slots, resolved);
    for (const [index, semanticId] of LIVE_DYNAMICS_SEMANTIC_IDS.entries()) {
      values[semanticId] = results[index]!.value;
      states[semanticId] = results[index]!.state;
    }
    return { values, states };
  };
}

async function carDynamics(query: EngineerDynamicsQuery): Promise<EngineerToolResult<EngineerDynamics>> {
  const laps: EngineerLap[] = [];
  let reason = "No lap telemetry is available";
  for (const source of query.sources) {
    const lap = await loadLap(source);
    if ("status" in lap) reason = lap.reason;
    else laps.push(lap);
  }
  const [first] = laps;
  if (!first) return unavailable(reason);
  const result = summariseCornerDynamics({
    gameId: first.gameId,
    laps: laps.map((lap) => ({ lap: lap.lap, valid: lap.valid, complete: lap.complete, packets: lap.packets, lapFractions: lapPositions(lap).fractions })),
    segments: await resolveLapSegments(first.trackId, first.gameId),
    ...(query.section === undefined ? {} : { section: query.section }),
    readFrame: dynamicsFrameReader(first.gameId),
  });
  const missing = query.sources.length - laps.length;
  if (result.status !== "ok" || missing === 0) return result;
  return { ...result, limitations: [...result.limitations, `${missing} of ${query.sources.length} laps could not be read`] };
}

export const engineerTraceWorkerJob: WorkerJob<EngineerTraceQuery, EngineerToolResult<EngineerLapTrace>> = {
  token: engineerTraceJob, prepareLap: true, run: traceLap,
};
export const engineerDynamicsWorkerJob: WorkerJob<EngineerDynamicsQuery, EngineerToolResult<EngineerDynamics>> = {
  token: engineerDynamicsJob, prepareLap: true, run: carDynamics,
};
export const engineerAllTimeBestWorkerJob: WorkerJob<AllTimeBestQuery, AllTimeBestLap | null> = {
  token: engineerAllTimeBestJob, prepareLap: true,
  run: ({ gameId, carId, trackId, trackLengthM }) => loadAllTimeBestLap(gameId, carId, trackId, trackLengthM),
};

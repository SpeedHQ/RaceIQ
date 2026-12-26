import type { GameId } from "@raceiq/shared/games/ids";
import type { ReplayPart, ReplayPartsSource, SemanticReplayFrame, SpectateLap, SpectatePose, SpectateSample, SpectateStretch } from "@raceiq/lap-replay-contracts";
import { calibratedProjection, resolveScenePoses, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { FRAME_IN_PART, readableValue, type FrameValues } from "./spectate-values";

type PlacedPose = NonNullable<SpectateSample["scenePose"]>;

/** Reads one part's columns as if every frame held its own record of values. */
class PartReader {
  private readonly part: ReplayPart;
  private readonly Values: new (frame: number) => FrameValues;
  private latest: { index: number; frame: SemanticReplayFrame } | null = null;

  constructor(part: ReplayPart) {
    this.part = part;
    class Values {
      readonly [FRAME_IN_PART]: number;
      constructor(frame: number) { this[FRAME_IN_PART] = frame; }
    }
    for (const channel of part.channels.values()) {
      Object.defineProperty(Values.prototype, channel.semanticId, {
        enumerable: true,
        get(this: Values) {
          const frame = this[FRAME_IN_PART];
          return readableValue(channel.semanticId, channel.valueAt(frame), channel.qualityAt(frame));
        },
      });
    }
    this.Values = Values as unknown as new (frame: number) => FrameValues;
  }

  values(frame: number): FrameValues {
    return new this.Values(frame);
  }

  frame(index: number): SemanticReplayFrame {
    if (this.latest?.index === index) return this.latest.frame;
    const { part } = this;
    const lmu = part.lmuAt(index);
    const frame: SemanticReplayFrame = {
      sequence: part.sequence[index]!,
      observedAt: { domain: part.clockDomains.observed, milliseconds: part.observedAt[index]! },
      receivedAt: { domain: part.clockDomains.received, milliseconds: part.receivedAt[index]! },
      simulator: part.simulator,
      values: Array.from(part.channels.values(), (channel) => ({
        semanticId: channel.semanticId, unit: channel.unit!, value: channel.valueAt(index), ...channel.qualityAt(index),
      })),
      ...(lmu ? { lmu } : {}),
    };
    this.latest = { index, frame };
    return frame;
  }
}

class PartSample implements SpectateSample {
  readonly time: number;
  readonly distance: number;
  readonly run: number;
  readonly frameIndex: number;
  readonly values: FrameValues;
  readonly scenePose?: PlacedPose | null;
  private readonly reader: PartReader;
  private readonly inPart: number;
  private readonly firstReading: number;
  private readings: readonly FrameValues[] | undefined;

  constructor(reader: PartReader, part: ReplayPart, index: number, firstReading: number, runOffset: number, scenePose: PlacedPose | null | undefined) {
    const { samples } = part;
    this.reader = reader;
    this.inPart = samples.frame[index]!;
    this.firstReading = firstReading;
    this.time = samples.time[index]!;
    this.distance = samples.distance[index]!;
    this.run = samples.run[index]! + runOffset;
    this.frameIndex = part.firstFrame + this.inPart;
    this.values = reader.values(this.inPart);
    if (scenePose !== undefined) this.scenePose = scenePose;
  }

  get frame(): SemanticReplayFrame {
    return this.reader.frame(this.inPart);
  }

  get inputTicks(): readonly FrameValues[] | undefined {
    if (this.firstReading === this.inPart) return undefined;
    return this.readings ??= Array.from({ length: this.inPart - this.firstReading + 1 }, (_, offset) => this.reader.values(this.firstReading + offset));
  }
}

interface PartSamples {
  runOffset: number;
  samples: PartSample[];
}
const readers = new WeakMap<ReplayPart, PartReader>();
const preparedSamples = new WeakMap<ReplayPart, PartSamples>();

function readerOf(part: ReplayPart): PartReader {
  let reader = readers.get(part);
  if (!reader) readers.set(part, reader = new PartReader(part));
  return reader;
}

function samplesOf(part: ReplayPart, runOffset: number, poses: readonly (PlacedPose | null)[] | undefined): PartSample[] {
  const known = poses ? undefined : preparedSamples.get(part);
  if (known?.runOffset === runOffset) return known.samples;
  const reader = readerOf(part), { frame } = part.samples;
  const samples: PartSample[] = [];
  let firstReading = 0;
  for (let index = 0; index < frame.length; index++) {
    // The lap's first frame can open two samples: one held at the line and one at its own time.
    if (index > 0 && frame[index] !== frame[index - 1]) firstReading = frame[index - 1]! + 1;
    samples.push(new PartSample(reader, part, index, firstReading, runOffset, poses?.[frame[index]!]));
  }
  if (!poses) preparedSamples.set(part, { runOffset, samples });
  return samples;
}

/** Poses per part, placed in one geographic frame. */
function placeParts(source: ReplayPartsSource, projection: TrackProjection | null): (readonly (PlacedPose | null)[] | undefined)[] {
  const frames: Parameters<typeof resolveScenePoses>[1] = [];
  const starts = source.parts.map((loaded, index) => {
    // A frame without values keeps headings from being measured across a part that is not loaded.
    if (index > 0 && !source.parts[index - 1] && frames.length) frames.push({ values: {}, states: {}, freshness: {} });
    const start = frames.length;
    if (loaded) {
      const reader = readerOf(loaded.data);
      for (let frame = 0; frame < loaded.data.frameCount; frame++) frames.push({ values: reader.values(frame), states: {}, freshness: {} });
    }
    return start;
  });
  const fixed = projection?.calibration ? calibratedProjection(projection) : null;
  let poses = resolveScenePoses("iracing", frames, fixed);
  if (!fixed && projection && !poses.some((pose) => pose?.source === "measured")) poses = resolveScenePoses("iracing", frames, projection);
  return source.parts.map((loaded, index) => loaded
    ? poses.slice(starts[index]!, starts[index]! + loaded.data.frameCount).map((pose) => pose ? { ...pose, y: pose.y ?? 0 } : null)
    : undefined);
}

function progresses(samples: readonly SpectateSample[]): boolean {
  let last = -Infinity, steps = 0;
  for (const { distance } of samples) {
    if (!Number.isFinite(distance) || distance < last - 0.01) return false;
    if (distance > last) steps++;
    last = distance;
  }
  return steps > 1;
}

/** Samples of every part, with run numbers that count over the whole lap. */
function samplesByPart(source: ReplayPartsSource, poses: ReturnType<typeof placeParts> | null): (PartSample[] | null)[] {
  let lastRun = -1, joins = false;
  return source.parts.map((loaded, index) => {
    if (!loaded) {
      joins = false;
      return null;
    }
    const continuesRun = joins && loaded.data.samples.continuesRun;
    const samples = samplesOf(loaded.data, continuesRun ? Math.max(0, lastRun) : lastRun + 1, poses?.[index]);
    lastRun = samples.at(-1)?.run ?? lastRun;
    joins = true;
    return samples;
  });
}

function movingSamples(source: ReplayPartsSource, byPart: readonly (PartSample[] | null)[]): (PartSample[] | null)[] {
  return byPart.map((samples, index) => samples && samples.filter((_, position) => source.parts[index]!.data.samples.motion[position] === 1));
}

/** Loaded parts next to each other form one stretch. */
function loadedStretches({ parts }: ReplayPartsSource["list"], played: readonly (PartSample[] | null)[]): SpectateStretch[] {
  const stretches: SpectateStretch[] = [];
  for (const [index, samples] of played.entries()) {
    if (!samples) continue;
    const { startSeconds, endSeconds } = parts[index]!;
    const end = index === parts.length - 1 ? endSeconds : samples.at(-1)?.time ?? endSeconds;
    const previous = played[index - 1] ? stretches.at(-1) : undefined;
    if (previous) previous.end = Math.max(previous.end, end);
    else stretches.push({ start: index === 0 ? 0 : samples[0]?.time ?? startSeconds, end });
  }
  return stretches;
}

const joined = (byPart: readonly (PartSample[] | null)[]): PartSample[] => byPart.flatMap((samples) => samples ?? []);

/**
 * The lap as far as its parts have arrived. Values are read from the parts' columns when a panel asks for them.
 * Samples of a part are reused while the lap grows, so adding a part costs little more than that part.
 */
export function replayPartsLap(source: ReplayPartsSource, options: { gameId: GameId; projection: TrackProjection | null; trackLengthM?: number }): SpectateLap {
  const { list } = source;
  const poses = options.gameId === "iracing" ? placeParts(source, options.projection) : null;
  const byPart = samplesByPart(source, poses);
  const samples = joined(byPart);
  const motionOnly = source.parts.some((part) => part?.data.simulator === "f1-2025");
  const playedByPart = motionOnly ? movingSamples(source, byPart) : byPart;
  const played = motionOnly ? joined(playedByPart) : samples;
  const complete = source.parts.every((part) => part !== null);
  const partOf = (frame: number) => source.parts.findIndex((part) => part !== null && frame >= part.data.firstFrame && frame < part.data.firstFrame + part.data.frameCount);
  return {
    samples,
    ...(motionOnly ? { motionSamples: played } : {}),
    maximumGapSeconds: list.maximumGapSeconds ?? undefined,
    duration: list.parts.at(-1)?.endSeconds ?? 0,
    distance: complete ? samples.reduce((furthest, { distance }) => distance > furthest ? distance : furthest, 0) : Number.NaN,
    hasProgress: progresses(played),
    ...(options.trackLengthM === undefined ? {} : { trackLengthM: options.trackLengthM }),
    replay: {
      requestedSemanticIds: list.requestedSemanticIds, sectorTimes: list.sectorTimes, sectorStarts: list.sectorStarts,
      ...source.summary,
    },
    parts: {
      source,
      complete,
      stretches: loadedStretches(list, playedByPart),
      frameAt: (index) => {
        const part = source.parts[partOf(index)]?.data;
        return part && readerOf(part).frame(index - part.firstFrame);
      },
      scenePoseAt: (index): SpectatePose | null | undefined => {
        const part = partOf(index);
        return part < 0 ? undefined : poses?.[part]?.[index - source.parts[part]!.data.firstFrame];
      },
    },
  };
}

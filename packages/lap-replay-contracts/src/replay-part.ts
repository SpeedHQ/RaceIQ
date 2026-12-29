import type { LmuLiveContextWire, LmuObservationWire } from "@raceiq/shared/telemetry/lmu-context";
import type { SemanticLapTelemetry, SemanticReplayFrame } from "./replay";

export const REPLAY_PART_MEDIA_TYPE = "application/vnd.raceiq.replay-part";

export interface ReplayPartRange {
  firstFrame: number;
  frameCount: number;
  startSeconds: number;
  endSeconds: number;
}

export interface ReplayPartsResponse {
  revision: string;
  frameCount: number;
  requestedSemanticIds: readonly string[];
  sectorTimes: SemanticLapTelemetry["sectorTimes"];
  sectorStarts: SemanticLapTelemetry["sectorStarts"];
  /** Longest silence between two samples that playback may bridge; null uses the default for the game. */
  maximumGapSeconds: number | null;
  parts: readonly ReplayPartRange[];
}

export type ReplaySummaryResponse = Pick<SemanticLapTelemetry, "insights" | "detectorCoverage" | "suspensionStops" | "suspensionIdle">;

/**
 * The moments a replay plays, one entry per distinct lap time. Several frames can share a moment: the frames after
 * the previous sample's `frame`, up to and including this one, are its readings in arrival order.
 */
export interface ReplayPartSamples {
  /** Index of the moment's last frame within the part. */
  frame: Uint32Array;
  /** Seconds since the start of the lap. */
  time: Float64Array;
  /** Metres since the start of the lap; NaN when unknown. */
  distance: Float64Array;
  /** Uninterrupted stretch the sample belongs to, counted from 0 at the start of the part. */
  run: Uint32Array;
  /** 1 when the car's pose was updated in this sample. */
  motion: Uint8Array;
  /** Whether the first sample continues the last run of the previous part. */
  continuesRun: boolean;
}

interface ReplayPartChannel {
  readonly semanticId: string;
  readonly unit: string | null | undefined;
  valueAt(frame: number): unknown;
  qualityAt(frame: number): { state?: string; freshness?: string };
  /** The numbers of a channel that is always one number or null (NaN here), without creating objects. */
  readonly numbers: Float64Array | null;
}

export interface ReplayPart {
  readonly firstFrame: number;
  readonly frameCount: number;
  readonly simulator: string;
  readonly clockDomains: { observed: string; received: string };
  readonly sequence: Float64Array;
  readonly observedAt: Float64Array;
  readonly receivedAt: Float64Array;
  readonly samples: ReplayPartSamples;
  readonly channels: ReadonlyMap<string, ReplayPartChannel>;
  lmuAt(frame: number): LmuLiveContextWire | undefined;
}

type NumberType = "f64" | "u32" | "u8";
type NumberArray = Float64Array | Uint32Array | Uint8Array;
interface ArrayRef { type: NumberType; offset: number; length: number }
/** `frames` lists where the value changes; without it there is one value per frame. */
interface ColumnRef { values: ArrayRef; frames?: ArrayRef }
interface TextTableRef { ends: ArrayRef; text: ArrayRef }
type ValueShape = "scalar" | { array: number } | { keys: string[] };
interface ChannelHeader {
  semanticId: string;
  unit?: string | null;
  qualities: { state?: string; freshness?: string }[];
  quality: ColumnRef;
  /** Numeric channels have one column per leaf of the shape; others index `table`. `present` marks whole values that are null. */
  shape?: ValueShape;
  leaves: ColumnRef[];
  present?: ColumnRef;
  table?: unknown[];
}
interface PartHeader {
  version: 1;
  firstFrame: number;
  frameCount: number;
  simulator: string;
  clockDomains: ReplayPart["clockDomains"];
  sequence: ArrayRef;
  observedAt: ArrayRef;
  receivedAt: ArrayRef;
  samples: { frame: ArrayRef; time: ArrayRef; distance: ArrayRef; run: ArrayRef; motion: ArrayRef; continuesRun: boolean };
  channels: ChannelHeader[];
  /** `index` is 0 for frames without a context, otherwise one more than its position in `contexts`. */
  lmu?: { index: ColumnRef; contexts: TextTableRef; observations: TextTableRef };
}

const MAGIC = 0x50515249;
const VERSION = 1;
const PREFIX_BYTES = 8;
const align = (offset: number) => (offset + 7) & ~7;

class ArrayWriter {
  private readonly arrays: NumberArray[] = [];
  private size = 0;

  add(values: NumberArray): ArrayRef {
    const type = values instanceof Float64Array ? "f64" : values instanceof Uint32Array ? "u32" : "u8";
    const ref: ArrayRef = { type, offset: this.size, length: values.length };
    this.arrays.push(values);
    this.size = align(this.size + values.byteLength);
    return ref;
  }

  column(values: Float64Array | Uint32Array): ColumnRef {
    const changes: number[] = [];
    for (let frame = 0; frame < values.length; frame++) if (frame === 0 || !Object.is(values[frame], values[frame - 1])) changes.push(frame);
    const changesBytes = changes.length * (4 + values.BYTES_PER_ELEMENT);
    if (changesBytes >= values.byteLength) return { values: this.add(values) };
    const picked = values instanceof Float64Array ? new Float64Array(changes.length) : new Uint32Array(changes.length);
    for (let index = 0; index < changes.length; index++) picked[index] = values[changes[index]!]!;
    return { values: this.add(picked), frames: this.add(Uint32Array.from(changes)) };
  }

  finish(header: PartHeader): Uint8Array<ArrayBuffer> {
    const json = new TextEncoder().encode(JSON.stringify(header));
    const start = align(PREFIX_BYTES + json.byteLength);
    const bytes = new Uint8Array(start + this.size);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, MAGIC, true);
    view.setUint32(4, json.byteLength, true);
    bytes.set(json, PREFIX_BYTES);
    let offset = start;
    for (const array of this.arrays) {
      bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
      offset = align(offset + array.byteLength);
    }
    return bytes;
  }
}

function shapeOf(value: unknown): ValueShape | null {
  const numeric = (item: unknown) => item === null || typeof item === "number";
  if (typeof value === "number") return "scalar";
  if (Array.isArray(value)) return value.every(numeric) ? { array: value.length } : null;
  if (value !== null && typeof value === "object" && Object.values(value).every(numeric)) return { keys: Object.keys(value) };
  return null;
}

function sameShape(left: ValueShape, right: ValueShape): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  if ("array" in left || "array" in right) return "array" in left && "array" in right && left.array === right.array;
  return left.keys.length === right.keys.length && left.keys.every((key, index) => key === right.keys[index]);
}

const leafKeys = (shape: ValueShape): (string | number)[] | null =>
  shape === "scalar" ? null : "array" in shape ? Array.from({ length: shape.array }, (_, index) => index) : shape.keys;

type EncodedValues = Pick<ChannelHeader, "shape" | "leaves" | "present" | "table">;
const isMissing = (value: unknown): value is null | undefined => value === null || value === undefined;

/** The shape all present values share; null when they differ, are not numeric or are all missing. */
function commonShape(values: readonly unknown[]): ValueShape | null {
  let shape: ValueShape | null = null;
  for (const value of values) {
    if (isMissing(value)) continue;
    const next = shapeOf(value);
    if (!next || (shape && !sameShape(shape, next))) return null;
    shape ??= next;
  }
  return shape;
}

function encodeNumbers(writer: ArrayWriter, values: readonly unknown[], shape: ValueShape): EncodedValues {
  const keys = leafKeys(shape);
  if (!keys) return { shape, leaves: [writer.column(Float64Array.from(values, (value) => (value as number | null | undefined) ?? Number.NaN))] };
  const leaves = keys.map((key) => writer.column(Float64Array.from(values, (value) => (value as Record<string | number, number | null> | null | undefined)?.[key] ?? Number.NaN)));
  return {
    shape,
    leaves,
    ...(values.some(isMissing) ? { present: writer.column(Uint32Array.from(values, (value) => (isMissing(value) ? 0 : 1))) } : {}),
  };
}

function encodeTable(writer: ArrayWriter, values: readonly unknown[]): EncodedValues {
  const table: unknown[] = [];
  const known = new Map<string, number>();
  const indices = Uint32Array.from(values, (value) => {
    const key = JSON.stringify(value ?? null);
    let index = known.get(key);
    if (index === undefined) {
      index = table.push(value ?? null) - 1;
      known.set(key, index);
    }
    return index;
  });
  return { leaves: [writer.column(indices)], table };
}

function encodeValues(writer: ArrayWriter, values: readonly unknown[]): EncodedValues {
  const shape = commonShape(values);
  return shape ? encodeNumbers(writer, values, shape) : encodeTable(writer, values);
}

/** Reads one channel of every frame in a single pass; a long lap has millions of readings. */
function encodeChannel(writer: ArrayWriter, frames: readonly SemanticReplayFrame[], position: number): ChannelHeader {
  const { semanticId, unit } = frames[0]!.values[position]!;
  const qualities: ChannelHeader["qualities"] = [];
  const quality = new Uint32Array(frames.length);
  const values = new Array<unknown>(frames.length);
  let current = -1;
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index]!, entry = frame.values[position];
    if (entry?.semanticId !== semanticId) throw new Error(`Replay frame ${frame.sequence} does not hold ${semanticId} at position ${position}`);
    const { state, freshness } = entry, held = qualities[current];
    if (!held || held.state !== state || held.freshness !== freshness) {
      current = qualities.findIndex((known) => known.state === state && known.freshness === freshness);
      if (current < 0) current = qualities.push({ state, freshness }) - 1;
    }
    quality[index] = current;
    values[index] = entry.value;
  }
  return { semanticId, unit, qualities, quality: writer.column(quality), ...encodeValues(writer, values) };
}

/** Distinct JSON texts, numbered in order of first use. */
class TextTable {
  private readonly known = new Map<string, number>();

  add(value: unknown): number {
    const json = JSON.stringify(value);
    const index = this.known.get(json) ?? this.known.size;
    this.known.set(json, index);
    return index;
  }

  write(writer: ArrayWriter): TextTableRef {
    const encoder = new TextEncoder();
    const texts = Array.from(this.known.keys(), (json) => encoder.encode(json));
    const text = new Uint8Array(texts.reduce((size, { byteLength }) => size + byteLength, 0));
    const ends = new Uint32Array(texts.length);
    let offset = 0;
    for (const [index, bytes] of texts.entries()) {
      text.set(bytes, offset);
      offset += bytes.byteLength;
      ends[index] = offset;
    }
    return { ends: writer.add(ends), text: writer.add(text) };
  }
}

/** A context repeats dozens of observations of which few change, so each distinct observation is stored once. */
function encodeLmu(writer: ArrayWriter, contexts: readonly (LmuLiveContextWire | undefined)[]): PartHeader["lmu"] {
  if (!contexts.some(Boolean)) return undefined;
  const stored = new TextTable(), observations = new TextTable();
  const lists = new Map<LmuLiveContextWire["supplemental"], number[]>();
  const observationsOf = ({ supplemental }: LmuLiveContextWire) => {
    let list = lists.get(supplemental);
    if (!list) lists.set(supplemental, list = supplemental.map((observation) => observations.add(observation)));
    return list;
  };
  const index = Uint32Array.from(contexts, (context) => context ? 1 + stored.add({ ...context, supplemental: observationsOf(context) }) : 0);
  return { index: writer.column(index), contexts: stored.write(writer), observations: observations.write(writer) };
}

/** Every frame must hold the same channels in the same order, as one replay request produces them. */
export function encodeReplayPart(firstFrame: number, frames: readonly SemanticReplayFrame[], samples: ReplayPartSamples): Uint8Array<ArrayBuffer> {
  const head = frames[0];
  if (!head) throw new Error("A replay part needs at least one frame");
  const writer = new ArrayWriter();
  return writer.finish({
    version: VERSION,
    firstFrame,
    frameCount: frames.length,
    simulator: head.simulator,
    clockDomains: { observed: head.observedAt.domain, received: head.receivedAt.domain },
    sequence: writer.add(Float64Array.from(frames, (frame) => frame.sequence)),
    observedAt: writer.add(Float64Array.from(frames, (frame) => frame.observedAt.milliseconds)),
    receivedAt: writer.add(Float64Array.from(frames, (frame) => frame.receivedAt.milliseconds)),
    samples: {
      frame: writer.add(samples.frame), time: writer.add(samples.time), distance: writer.add(samples.distance),
      run: writer.add(samples.run), motion: writer.add(samples.motion), continuesRun: samples.continuesRun,
    },
    channels: head.values.map((_, position) => encodeChannel(writer, frames, position)),
    lmu: encodeLmu(writer, frames.map(({ lmu }) => lmu)),
  });
}

function readArray(bytes: Uint8Array<ArrayBuffer>, start: number, { type, offset, length }: ArrayRef): NumberArray {
  const from = bytes.byteOffset + start + offset;
  if (type === "f64") return new Float64Array(bytes.buffer, from, length);
  if (type === "u32") return new Uint32Array(bytes.buffer, from, length);
  return new Uint8Array(bytes.buffer, from, length);
}

/** Changes are written out to one value per frame on first use, so channels no panel shows cost nothing. */
function lazyColumn<Values extends NumberArray>(read: (ref: ArrayRef) => NumberArray, ref: ColumnRef, frameCount: number): () => Values {
  let dense: Values | undefined;
  return () => {
    if (dense) return dense;
    const values = read(ref.values) as Values;
    if (!ref.frames) return dense = values;
    const frames = read(ref.frames);
    const filled = (values instanceof Float64Array ? new Float64Array(frameCount) : new Uint32Array(frameCount)) as Values;
    for (let index = 0; index < frames.length; index++) filled.fill(values[index]!, frames[index]!, frames[index + 1] ?? frameCount);
    return dense = filled;
  };
}

function decodeChannel(read: (ref: ArrayRef) => NumberArray, frameCount: number, header: ChannelHeader): ReplayPartChannel {
  const { semanticId, unit, qualities, shape, table } = header;
  const quality = lazyColumn<Uint32Array>(read, header.quality, frameCount);
  const leaves = header.leaves.map((leaf) => lazyColumn<Float64Array>(read, leaf, frameCount));
  const present = header.present && lazyColumn<Uint32Array>(read, header.present, frameCount);
  const keys = shape ? leafKeys(shape) : null;
  const numberAt = (leaf: number, frame: number) => {
    const value = leaves[leaf]!()[frame]!;
    return Number.isNaN(value) ? null : value;
  };
  const valueAt = (frame: number): unknown => {
    if (table) return table[leaves[0]!()[frame]!];
    if (!keys) return numberAt(0, frame);
    if (present && present()[frame] === 0) return null;
    if (typeof keys[0] !== "string") return keys.map((_, leaf) => numberAt(leaf, frame));
    const value: Record<string, number | null> = {};
    for (let leaf = 0; leaf < keys.length; leaf++) value[keys[leaf]!] = numberAt(leaf, frame);
    return value;
  };
  return {
    semanticId, unit, valueAt,
    qualityAt: (frame) => qualities[quality()[frame]!]!,
    get numbers() { return shape === "scalar" ? leaves[0]!() : null; },
  };
}

function readText(read: (ref: ArrayRef) => NumberArray, table: TextTableRef, index: number): unknown {
  const ends = read(table.ends);
  return JSON.parse(new TextDecoder().decode(read(table.text).subarray(index > 0 ? ends[index - 1] : 0, ends[index])));
}

/** Reads the numbers in place: `buffer` must stay unchanged while the part is used. */
export function decodeReplayPart(buffer: ArrayBuffer): ReplayPart {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.byteLength < PREFIX_BYTES || view.getUint32(0, true) !== MAGIC) throw new Error("Invalid replay part");
  const headerBytes = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(PREFIX_BYTES, PREFIX_BYTES + headerBytes))) as PartHeader;
  if (header.version !== VERSION) throw new Error(`Unsupported replay part version ${header.version}`);
  const start = align(PREFIX_BYTES + headerBytes);
  const read = (ref: ArrayRef) => readArray(bytes, start, ref);
  const { frameCount, samples, lmu } = header;
  const lmuIndex = lmu && lazyColumn<Uint32Array>(read, lmu.index, frameCount);
  return {
    firstFrame: header.firstFrame,
    frameCount,
    simulator: header.simulator,
    clockDomains: header.clockDomains,
    sequence: read(header.sequence) as Float64Array,
    observedAt: read(header.observedAt) as Float64Array,
    receivedAt: read(header.receivedAt) as Float64Array,
    samples: {
      frame: read(samples.frame) as Uint32Array,
      time: read(samples.time) as Float64Array,
      distance: read(samples.distance) as Float64Array,
      run: read(samples.run) as Uint32Array,
      motion: read(samples.motion) as Uint8Array,
      continuesRun: samples.continuesRun,
    },
    channels: new Map(header.channels.map((channel) => [channel.semanticId, decodeChannel(read, frameCount, channel)])),
    lmuAt(frame) {
      const position = lmuIndex?.()[frame];
      if (!lmu || !position) return undefined;
      const context = readText(read, lmu.contexts, position - 1) as Omit<LmuLiveContextWire, "supplemental"> & { supplemental: number[] };
      return { ...context, supplemental: context.supplemental.map((index) => readText(read, lmu.observations, index) as LmuObservationWire) };
    },
  };
}

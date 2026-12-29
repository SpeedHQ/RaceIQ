import { isLmuLiveContextWire, type LmuLiveContextWire, type LmuObservationWire } from "@raceiq/shared/telemetry/lmu-context";
import type { SemanticLapTelemetry, SemanticReplayFrame } from "./replay";

export const SEMANTIC_REPLAY_MEDIA_TYPE = "application/vnd.raceiq.semantic-replay+json";
export const MOTION_REPLAY_MEDIA_TYPE = "application/vnd.raceiq.motion-replay+json";
const FORMAT = "raceiq-semantic-replay-v1";
type ValueDefinition = Omit<SemanticReplayFrame["values"][number], "value">;
type CompactContext = Omit<LmuLiveContextWire, "supplemental"> & { supplemental: number[] };
type CompactFrame = Omit<SemanticReplayFrame, "values" | "lmu"> & {
  values: Array<[definitionIndex: number, value: unknown]>;
  lmu?: CompactContext;
};
type CompactSemanticLapTelemetry = Omit<SemanticLapTelemetry, "envelopes"> & {
  format: typeof FORMAT;
  definitions: ValueDefinition[];
  supplemental: LmuObservationWire[];
  envelopes: CompactFrame[];
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Object key order is not part of observation identity; every field and timestamp is.
function contentKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(contentKey).join(",")}]`;
  if (record(value)) return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${contentKey(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

export function createSemanticReplayEncoder(): {
  addFrame(frame: SemanticReplayFrame): void;
  finish(metadata: Omit<SemanticLapTelemetry, "envelopes">): CompactSemanticLapTelemetry;
} {
  const definitions: ValueDefinition[] = [];
  const supplemental: LmuObservationWire[] = [];
  const envelopes: CompactFrame[] = [];
  const definitionKeys = new Map<string, number>();
  const observationKeys = new Map<string, number>();
  const previousDefinitions: number[] = [];
  const observationReferences = new WeakMap<LmuObservationWire, number>();

  function definitionIndex(entry: SemanticReplayFrame["values"][number], position: number): number {
    const cached = previousDefinitions[position];
    const previous = cached === undefined ? undefined : definitions[cached];
    if (previous && previous.semanticId === entry.semanticId && previous.unit === entry.unit &&
        previous.state === entry.state && previous.freshness === entry.freshness) return cached!;
    const { value: _value, ...definition } = entry;
    const key = contentKey(definition);
    let index = definitionKeys.get(key);
    if (index === undefined) {
      index = definitions.length;
      definitions.push(definition);
      definitionKeys.set(key, index);
    }
    previousDefinitions[position] = index;
    return index;
  }

  function observationIndex(observation: LmuObservationWire): number {
    const cached = observationReferences.get(observation);
    if (cached !== undefined) return cached;
    const key = contentKey(observation);
    let index = observationKeys.get(key);
    if (index === undefined) {
      index = supplemental.length;
      supplemental.push(observation);
      observationKeys.set(key, index);
    }
    observationReferences.set(observation, index);
    return index;
  }

  return {
    addFrame(frame) {
      const { values, lmu, ...metadata } = frame;
      envelopes.push({
        ...metadata,
        values: values.map((entry, position) => [definitionIndex(entry, position), entry.value]),
        ...(lmu === undefined ? {} : { lmu: { ...lmu, supplemental: lmu.supplemental.map(observationIndex) } }),
      });
    },
    finish(metadata) {
      return { ...metadata, format: FORMAT, definitions, supplemental, envelopes };
    },
  };
}

export function packSemanticLapTelemetry(value: SemanticLapTelemetry): CompactSemanticLapTelemetry {
  const encoder = createSemanticReplayEncoder();
  for (const frame of value.envelopes) encoder.addFrame(frame);
  const { envelopes: _envelopes, ...metadata } = value;
  return encoder.finish(metadata);
}

function invalid(): never {
  throw new TypeError("Invalid semantic replay telemetry");
}

function definition(value: unknown): value is ValueDefinition {
  return record(value) && typeof value.semanticId === "string" &&
    (value.unit === undefined || value.unit === null || typeof value.unit === "string") &&
    (value.state === undefined || typeof value.state === "string") &&
    (value.freshness === undefined || typeof value.freshness === "string");
}

function timestamp(value: unknown): boolean {
  return record(value) && typeof value.domain === "string" && typeof value.milliseconds === "number" && Number.isFinite(value.milliseconds);
}

function frameMetadata(value: unknown): value is Record<string, unknown> & Pick<SemanticReplayFrame, "sequence" | "observedAt" | "receivedAt" | "simulator"> {
  return record(value) && Number.isSafeInteger(value.sequence) && timestamp(value.observedAt) && timestamp(value.receivedAt) && typeof value.simulator === "string";
}

function lapMetadata(value: Record<string, unknown>): boolean {
  const numbers = (items: unknown) => items === undefined || items === null || Array.isArray(items) && items.every((item) => typeof item === "number" && Number.isFinite(item));
  return Number.isSafeInteger(value.lapId) && Array.isArray(value.requestedSemanticIds) && value.requestedSemanticIds.every((id) => typeof id === "string") &&
    numbers(value.sectorTimes) && numbers(value.sectorStarts) &&
    (value.insights === undefined || Array.isArray(value.insights)) &&
    (value.detectorCoverage === undefined || Array.isArray(value.detectorCoverage)) &&
    (value.parseError === undefined || value.parseError === null || typeof value.parseError === "string");
}

function jsonValue(value: unknown, validated: WeakSet<object>, visiting: WeakSet<object>): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (validated.has(value)) return true;
  if (visiting.has(value)) return false;
  const array = Array.isArray(value);
  if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  visiting.add(value);
  for (const entry of array ? value : Object.values(value)) {
    if (!jsonValue(entry, validated, visiting)) return false;
  }
  visiting.delete(value);
  validated.add(value);
  return true;
}

function observation(value: unknown): value is LmuObservationWire {
  if (!record(value)) return false;
  // Reuse the authoritative observation validator once per dictionary entry.
  return isLmuLiveContextWire({
    schemaVersion: 1,
    key: { sessionKey: value.sessionKey, captureSequence: "0", frameTime: value.acquiredAt },
    status: "unavailable",
    playerVehicleId: value.applicability === "player-vehicle" ? value.vehicleId : null,
    supplemental: [value],
  });
}

function dictionaryIndex(value: unknown, length: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value >= length) invalid();
  return value;
}

function decodeContext(value: unknown, supplemental: readonly LmuObservationWire[]): LmuLiveContextWire {
  if (!record(value) || !Array.isArray(value.supplemental)) throw new TypeError("Invalid LMU historical context");
  const { supplemental: indices, ...metadata } = value;
  // Validate frame-local keys and competitors without rescanning dictionary payloads.
  const context = { ...metadata, supplemental: [] };
  if (!isLmuLiveContextWire(context)) throw new TypeError("Invalid LMU historical context");
  const ids = new Set<string>();
  const observations: LmuObservationWire[] = [];
  for (const index of indices) {
    const entry = supplemental[dictionaryIndex(index, supplemental.length)]!;
    if (entry.sessionKey !== context.key.sessionKey ||
        (entry.applicability === "player-vehicle" && entry.vehicleId !== context.playerVehicleId) || ids.has(entry.semanticId)) {
      throw new TypeError("Invalid LMU historical context");
    }
    ids.add(entry.semanticId);
    observations.push(entry);
  }
  return { ...context, supplemental: observations };
}

/** A replay sent without the compact format is already the consumer model and only needs checking. */
function checkExpandedFrames(frames: readonly unknown[], validated: WeakSet<object>, visiting: WeakSet<object>): void {
  for (const frame of frames) {
    if (!frameMetadata(frame) || !Array.isArray(frame.values)) invalid();
    for (const entry of frame.values) checkExpandedValue(entry, validated, visiting);
    if (frame.lmu !== undefined && !isLmuLiveContextWire(frame.lmu)) throw new TypeError("Invalid LMU historical context");
  }
}

function checkExpandedValue(entry: unknown, validated: WeakSet<object>, visiting: WeakSet<object>): void {
  if (!record(entry) || !Object.hasOwn(entry, "value") || !jsonValue(entry.value, validated, visiting) || !definition(entry)) invalid();
}

function isStandardDefinition(entry: ValueDefinition): boolean {
  return Object.keys(entry).length === 4 &&
    Object.hasOwn(entry, "unit") && Object.hasOwn(entry, "state") && Object.hasOwn(entry, "freshness") && Object.hasOwn(entry, "semanticId");
}

type ReplayValue = SemanticReplayFrame["values"][number];

/** Decoding state shared by every frame of one replay. */
interface ReplayDictionary {
  readonly definitions: readonly ValueDefinition[];
  readonly standardDefinitions: readonly boolean[];
  readonly supplemental: readonly LmuObservationWire[];
  readonly validated: WeakSet<object>;
  readonly visiting: WeakSet<object>;
  /** Decode into the arrays of the received value instead of new ones. */
  readonly consume: boolean | undefined;
  /** The last scalar decoded for each definition, present when equal scalars share one entry. */
  readonly previousScalars: ReplayValue[] | undefined;
}

interface DecodeOptions { consume: boolean; shareScalars?: boolean }

function readDefinitions(definitions: readonly unknown[]): readonly ValueDefinition[] {
  for (const entry of definitions) {
    if (!definition(entry) || Object.hasOwn(entry, "value")) invalid();
  }
  return definitions as readonly ValueDefinition[];
}

function readDictionary(value: Record<string, unknown>, validated: WeakSet<object>, visiting: WeakSet<object>, options: DecodeOptions | undefined): ReplayDictionary {
  if (value.format !== FORMAT || !Array.isArray(value.definitions) || !Array.isArray(value.supplemental)) invalid();
  const definitions = readDefinitions(value.definitions);
  const standardDefinitions = definitions.map(isStandardDefinition);
  const supplemental: LmuObservationWire[] = value.supplemental;
  for (const entry of supplemental) {
    if (!observation(entry)) throw new TypeError("Invalid LMU historical context");
  }
  return { definitions, standardDefinitions, supplemental, validated, visiting, consume: options?.consume, previousScalars: options?.shareScalars ? [] : undefined };
}

function isValueTuple(entry: unknown, { validated, visiting }: ReplayDictionary): entry is [definitionIndex: unknown, value: unknown] {
  return Array.isArray(entry) && entry.length === 2 && jsonValue(entry[1], validated, visiting);
}

const isScalar = (value: unknown): boolean => value === null || typeof value !== "object";

function decodeValue(entry: unknown, dictionary: ReplayDictionary): ReplayValue {
  if (!isValueTuple(entry, dictionary)) invalid();
  const index = dictionaryIndex(entry[0], dictionary.definitions.length);
  const value = entry[1];
  const scalars = isScalar(value) ? dictionary.previousScalars : undefined;
  const previous = scalars?.[index];
  if (previous && Object.is(previous.value, value)) return Object.isFrozen(previous) ? previous : Object.freeze(previous);
  const def = dictionary.definitions[index]!;
  const decoded: ReplayValue = dictionary.standardDefinitions[index]
    ? { semanticId: def.semanticId, unit: def.unit, state: def.state, freshness: def.freshness, value }
    : { ...def, value };
  if (scalars) scalars[index] = decoded;
  return decoded;
}

function decodeFrame(frame: unknown, dictionary: ReplayDictionary): SemanticReplayFrame {
  if (!frameMetadata(frame) || !Array.isArray(frame.values)) invalid();
  const { values, lmu, ...metadata } = frame;
  const expanded: ReplayValue[] = dictionary.consume ? values : new Array(values.length);
  for (let i = 0; i < values.length; i++) expanded[i] = decodeValue(values[i], dictionary);
  return { ...metadata, values: expanded, ...(lmu === undefined ? {} : { lmu: decodeContext(lmu, dictionary.supplemental) }) };
}

/** Decode the negotiated wire representation into the unchanged replay consumer model. */
function* decodeFrames(value: unknown, options?: DecodeOptions): Generator<void, SemanticLapTelemetry> {
  if (!record(value) || !lapMetadata(value) || !Array.isArray(value.envelopes)) invalid();
  const validated = new WeakSet<object>();
  const visiting = new WeakSet<object>();
  if (!Object.hasOwn(value, "format")) {
    checkExpandedFrames(value.envelopes, validated, visiting);
    return value as unknown as SemanticLapTelemetry;
  }
  const dictionary = readDictionary(value, validated, visiting, options);
  const envelopes: SemanticReplayFrame[] = dictionary.consume ? value.envelopes : new Array(value.envelopes.length);
  for (let frameIndex = 0; frameIndex < value.envelopes.length; frameIndex++) {
    if (frameIndex && frameIndex % 32 === 0) yield;
    envelopes[frameIndex] = decodeFrame(value.envelopes[frameIndex], dictionary);
  }
  const { format: _format, definitions: _definitions, supplemental: _supplemental, envelopes: _envelopes, ...metadata } = value;
  return { ...metadata, envelopes } as SemanticLapTelemetry;
}

export function decodeSemanticLapTelemetry(value: unknown, options?: { consume: boolean }): SemanticLapTelemetry {
  const frames = decodeFrames(value, options);
  let step = frames.next();
  while (!step.done) step = frames.next();
  return step.value;
}

export async function decodeBackgroundLapTelemetry(value: unknown): Promise<SemanticLapTelemetry> {
  const frames = decodeFrames(value, { consume: true, shareScalars: true });
  let sliceEnd = performance.now() + 8;
  for (let step = frames.next(); ; step = frames.next()) {
    if (step.done) return step.value;
    if (performance.now() >= sliceEnd) {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
      sliceEnd = performance.now() + 8;
    }
  }
}

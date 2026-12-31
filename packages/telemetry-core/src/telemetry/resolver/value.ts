import type { TelemetryStructuredValueSchema, TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { Mapping, NativeObject } from "./plan";

export function sources(mapping: Exclude<Mapping, { kind: "unavailable" }>): readonly string[] { return Array.isArray(mapping.sources) ? mapping.sources : Object.values(mapping.sources).flat(); }
function readPath(value: unknown, path: readonly string[]): unknown {
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as NativeObject)[key];
  }
  return value;
}
interface CollectionPathSegment { readonly key: string; readonly collection: boolean }
export interface CompiledSource {
  readonly channel: string;
  readonly packetPath: readonly CollectionPathSegment[];
  readonly native?: { readonly flatKey: string; readonly path: readonly CollectionPathSegment[] };
}
function compileCollectionPath(keys: readonly string[]): readonly CollectionPathSegment[] {
  return keys.map((key) => (key.endsWith("[]") ? { key: key.slice(0, -2), collection: true } : { key, collection: false }));
}
export function compileSource(channel: string): CompiledSource {
  if (channel.startsWith("TelemetryPacket.")) return { channel, packetPath: compileCollectionPath(channel.slice(16).split(".")) };
  const keys = channel.split(".");
  const nativeKeys = keys.slice(1);
  return { channel, packetPath: compileCollectionPath(keys), native: { flatKey: nativeKeys.join("."), path: compileCollectionPath(nativeKeys) } };
}
function readCollectionPath(value: unknown, path: readonly CollectionPathSegment[], start = 0): unknown {
  for (let index = start; index < path.length; index += 1) {
    if (value === null || typeof value !== "object") return undefined;
    const segment = path[index];
    const child = (value as NativeObject)[segment.key];
    if (segment.collection) {
      if (!Array.isArray(child)) return undefined;
      const next = index + 1;
      return child.map((item) => readCollectionPath(item, path, next));
    }
    value = child;
  }
  return value;
}
export function readSource(frame: NativeObject, source: CompiledSource): unknown {
  const packetValue = readCollectionPath(frame.packet ?? frame, source.packetPath);
  if (packetValue !== undefined || source.native === undefined) return packetValue;
  if (frame.nativeValues === null || typeof frame.nativeValues !== "object") return undefined;
  const nativeValues = frame.nativeValues as NativeObject;
  const { flatKey, path } = source.native;
  return flatKey in nativeValues ? nativeValues[flatKey] : readCollectionPath(nativeValues, path);
}
export const INVALID_VALUE = Symbol("invalid telemetry value");
export function packetField(frame: NativeObject, field: keyof TelemetryPacket): unknown {
  return frame[field] ??
    (frame.packet !== null && typeof frame.packet === "object"
      ? (frame.packet as NativeObject)[field]
      : undefined);
}
function cardinalityAccepts(
  count: number,
  cardinality: TelemetryVariableDefinition["cardinality"],
): boolean {
  return cardinality.kind === "scalar"
    ? count === 1
    : cardinality.kind === "fixed"
      ? count === cardinality.count
      : count >= cardinality.min &&
        (cardinality.max === undefined || count <= cardinality.max);
}

function primitiveAccepts(
  value: unknown,
  valueType: Exclude<
    TelemetryVariableDefinition["valueType"],
    "structured"
  >,
  enumDomain?: readonly string[],
): boolean {
  if (valueType === "number") {
    return typeof value === "number" && Number.isFinite(value);
  }
  if (valueType === "boolean") return typeof value === "boolean";
  if (valueType === "string") return typeof value === "string";
  return (
    typeof value === "string" &&
    (enumDomain === undefined || enumDomain.includes(value))
  );
}

function indexedLength(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length;
  if (
    ArrayBuffer.isView(value) &&
    !(value instanceof DataView) &&
    "length" in value &&
    typeof value.length === "number"
  ) {
    return value.length;
  }
  return undefined;
}

function indexedValue(value: unknown, index: number): unknown {
  return value !== null && typeof value === "object"
    ? Reflect.get(value, String(index))
    : undefined;
}

function valueFieldLeaf(value: unknown): unknown {
  if (value !== null && typeof value === "object" && !Array.isArray(value) && "value" in value) return value.value;
  return value;
}

function structuredLeafAccepts(
  schema: TelemetryStructuredValueSchema,
  value: unknown,
  allowNullEntries: boolean,
): boolean {
  if (value === null && allowNullEntries) return true;
  if (schema.fields.length === 1 && schema.fields[0].id === "value") {
    const field = schema.fields[0];
    return primitiveAccepts(valueFieldLeaf(value), field.valueType, field.enumDomain);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return schema.fields.every((field) =>
    primitiveAccepts(readPath(value, [field.id]), field.valueType, field.enumDomain),
  );
}

function structuredValueAccepts(
  variable: TelemetryVariableDefinition,
  input: unknown,
  allowNullEntries: boolean,
): boolean {
  const schema = variable.structuredSchema;
  if (!schema) return input !== null && typeof input === "object";

  const validate = (value: unknown, depth: number): boolean => {
    if (depth < schema.indices.length) {
      const length = indexedLength(value);
      if (
        length === undefined ||
        !cardinalityAccepts(length, schema.indices[depth].cardinality)
      ) {
        return false;
      }
      for (let index = 0; index < length; index += 1) {
        if (!validate(indexedValue(value, index), depth + 1)) return false;
      }
      return true;
    }

    return structuredLeafAccepts(schema, value, allowNullEntries);
  };

  return validate(input, 0);
}

function canonicalEnum(
  input: unknown,
  domain?: readonly string[],
): string | typeof INVALID_VALUE {
  const value =
    typeof input === "string"
      ? input
      : typeof input === "number" && Number.isFinite(input)
        ? String(input)
        : undefined;
  return value !== undefined && (domain === undefined || domain.includes(value))
    ? value
    : INVALID_VALUE;
}

const SPARSE_COMPETITOR_ARRAYS: Record<string, true> = {
  "motion.competitor.position-x": true, "motion.competitor.position-y": true, "motion.competitor.position-z": true,
  "motion.competitor.speed": true, "motion.competitor.yaw": true, "race.competitor.in-pits": true,
};

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function canonicalPrimitive(
  input: unknown,
  valueType: TelemetryVariableDefinition["valueType"],
  enumDomain?: readonly string[],
): unknown | typeof INVALID_VALUE {
  if (valueType === "number") return isFiniteNumber(input) ? input : INVALID_VALUE;
  if (valueType === "boolean") {
    if (typeof input === "boolean") return input;
    return isFiniteNumber(input) ? input !== 0 : INVALID_VALUE;
  }
  if (valueType === "string") return typeof input === "string" ? input : INVALID_VALUE;
  return valueType === "enum" ? canonicalEnum(input, enumDomain) : INVALID_VALUE;
}

function canonicalStructured(
  variable: TelemetryVariableDefinition,
  input: unknown,
  allowNullEntries: boolean,
): unknown | typeof INVALID_VALUE {
  const sparse = SPARSE_COMPETITOR_ARRAYS[variable.id] === true;
  if (sparse && Array.isArray(input)) {
    for (let index = 0; index < input.length; index += 1) {
      if (input[index] === undefined) input[index] = null;
    }
  }
  return structuredValueAccepts(variable, input, allowNullEntries || sparse) ? input : INVALID_VALUE;
}

function collectionLengthAccepts(count: number, { shape, cardinality, ordering }: TelemetryVariableDefinition): boolean {
  return cardinalityAccepts(count, cardinality) && (shape === "array" || ordering === undefined || count === ordering.length);
}

function canonicalCollection(variable: TelemetryVariableDefinition, input: unknown[]): unknown[] | typeof INVALID_VALUE {
  if (!collectionLengthAccepts(input.length, variable)) return INVALID_VALUE;
  const { valueType, enumDomain } = variable;
  if (valueType === "structured") return input;
  const converts = valueType === "boolean" || valueType === "enum";
  for (let index = 0; index < input.length; index += 1) {
    const value = canonicalPrimitive(input[index], valueType, enumDomain);
    if (value === INVALID_VALUE) return INVALID_VALUE;
    if (converts) input[index] = value;
  }
  return input;
}

export function canonicalValue(
  variable: TelemetryVariableDefinition,
  input: unknown,
  allowNullEntries = false,
): unknown | typeof INVALID_VALUE {
  const { shape } = variable;
  if (shape === "structured") return canonicalStructured(variable, input, allowNullEntries);
  const expectsCollection = shape === "per-wheel" || shape === "vector" || shape === "array";
  if (Array.isArray(input)) return expectsCollection ? canonicalCollection(variable, input) : INVALID_VALUE;
  return expectsCollection ? INVALID_VALUE : canonicalPrimitive(input, variable.valueType, variable.enumDomain);
}

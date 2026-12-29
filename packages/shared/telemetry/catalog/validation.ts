import { KNOWN_GAME_IDS, type GameId } from "../../games/ids";
import type {
  TelemetryCatalogData,
  TelemetryStructuredValueSchema,
  TelemetryValueCardinality,
  TelemetryVariableDefinition,
} from "./contracts";
import {
  TELEMETRY_CATALOG,
  TELEMETRY_CATALOG_HASH,
  TELEMETRY_CATALOG_SCHEMA_VERSION,
  TELEMETRY_CATALOG_VERSION,
} from "./data";

function hasFiniteEnumDomain(domain: readonly string[] | undefined): boolean {
  if (!domain?.length) return false;
  const normalized = domain.map((value) => value.trim().toLowerCase());
  return (
    normalized.every(
      (value) => value.length > 0 && !/^(?:\*|any|unknown)$/.test(value),
    ) && new Set(normalized).size === normalized.length
  );
}

function validCardinality(cardinality: TelemetryValueCardinality): boolean {
  return cardinality.kind === "scalar"
    ? true
    : cardinality.kind === "fixed"
      ? Number.isInteger(cardinality.count) && cardinality.count > 0
      : Number.isInteger(cardinality.min) &&
        cardinality.min >= 0 &&
        (cardinality.max === undefined ||
          (Number.isInteger(cardinality.max) &&
            cardinality.max >= cardinality.min));
}

function sameCardinality(
  left: TelemetryValueCardinality,
  right: TelemetryValueCardinality,
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === "scalar" ||
      (left.kind === "fixed" &&
        right.kind === "fixed" &&
        left.count === right.count) ||
      (left.kind === "variable" &&
        right.kind === "variable" &&
        left.min === right.min &&
        left.max === right.max))
  );
}

type AvailableTelemetryLink = Exclude<
  TelemetryVariableDefinition["games"][GameId],
  { kind: "unavailable" }
>;

interface KnownInputs {
  packetFields: ReadonlySet<string>;
  sourcePathsByGame: Record<GameId, ReadonlySet<string>>;
}

function hasFixedOrder(
  variable: TelemetryVariableDefinition,
  count: number,
  order: string,
): boolean {
  return (
    variable.cardinality.kind === "fixed" &&
    variable.cardinality.count === count &&
    variable.ordering?.join(",") === order
  );
}

function hasStructuredLayout(variable: TelemetryVariableDefinition): boolean {
  const { cardinality, ordering, structuredSchema } = variable;
  return (
    !!ordering?.length &&
    !!structuredSchema?.indices.length &&
    !!structuredSchema.fields.length &&
    sameCardinality(cardinality, structuredSchema.indices[0].cardinality)
  );
}

function hasShapeLayout(variable: TelemetryVariableDefinition): boolean {
  switch (variable.shape) {
    case "scalar":
      return variable.cardinality.kind === "scalar";
    case "per-wheel":
      return hasFixedOrder(variable, 4, "FL,FR,RL,RR");
    case "vector":
      return hasFixedOrder(variable, 3, "x,y,z");
    case "array":
      return variable.cardinality.kind === "variable" && !!variable.ordering?.length;
    case "structured":
      return hasStructuredLayout(variable);
    default:
      return true;
  }
}

function hasCompatibleShape(variable: TelemetryVariableDefinition): boolean {
  const isStructured = variable.shape === "structured";
  if (isStructured !== (variable.valueType === "structured")) return false;
  if (!isStructured && variable.structuredSchema) return false;
  return hasShapeLayout(variable);
}

function hasValidEnumDomain(value: {
  valueType: string;
  enumDomain?: readonly string[];
}): boolean {
  return value.valueType === "enum"
    ? hasFiniteEnumDomain(value.enumDomain)
    : !value.enumDomain;
}

/** Adds the id; false when it is empty or already taken. */
function addUniqueId(ids: Set<string>, id: string): boolean {
  if (!id || ids.has(id)) return false;
  ids.add(id);
  return true;
}

function hasValidIndices(schema: TelemetryStructuredValueSchema): boolean {
  const ids = new Set<string>();
  return schema.indices.every(
    (index) => addUniqueId(ids, index.id) && validCardinality(index.cardinality),
  );
}

function hasValidFields(schema: TelemetryStructuredValueSchema): boolean {
  const ids = new Set<string>();
  return schema.fields.every(
    (field) =>
      addUniqueId(ids, field.id) &&
      field.dimensions.length !== 0 &&
      hasValidEnumDomain(field),
  );
}

function hasValidRange({ range }: TelemetryVariableDefinition): boolean {
  return (
    !range ||
    (Number.isFinite(range.min) &&
      Number.isFinite(range.max) &&
      range.min <= range.max)
  );
}

/** Checked in order: later rules read fields that earlier rules require. */
const VARIABLE_RULES: readonly {
  problem: string;
  isMet: (variable: TelemetryVariableDefinition) => boolean;
}[] = [
  {
    problem: "must declare label, unit, and description",
    isMet: ({ label, description, canonicalUnit }) =>
      !!label && !!description && !!canonicalUnit,
  },
  {
    problem: "has incomplete value contract",
    isMet: ({ valueType, dimensions, cardinality, limitations }) =>
      !!valueType &&
      dimensions.length !== 0 &&
      !!cardinality &&
      Array.isArray(limitations),
  },
  {
    problem: "has incompatible cardinality or ordering",
    isMet: hasCompatibleShape,
  },
  {
    problem: "has invalid cardinality",
    isMet: ({ cardinality }) => validCardinality(cardinality),
  },
  {
    problem: "has invalid structured index schema",
    isMet: ({ structuredSchema }) =>
      !structuredSchema || hasValidIndices(structuredSchema),
  },
  {
    problem: "has invalid structured field schema",
    isMet: ({ structuredSchema }) =>
      !structuredSchema || hasValidFields(structuredSchema),
  },
  { problem: "has invalid enum domain", isMet: hasValidEnumDomain },
  { problem: "has invalid range", isMet: hasValidRange },
];

function assertVariableContract(variable: TelemetryVariableDefinition): void {
  for (const { problem, isMet } of VARIABLE_RULES) {
    if (!isMet(variable)) throw new Error(`${variable.id} ${problem}`);
  }
}

/** Path the source inventory must list for this input, if it is catalogued. */
function cataloguedSourcePath(
  gameId: GameId,
  input: string,
): string | undefined {
  if (/^(?:f1|acc|iracing|lmu)\./.test(input)) return input;
  if (gameId !== "iracing" || !input.startsWith("iRacing.")) return undefined;
  const path = input.slice("iRacing.".length);
  const isUncataloguedSessionInfo =
    path.startsWith("SessionInfo.") &&
    !/^[A-Z]/.test(path.slice("SessionInfo.".length));
  return isUncataloguedSessionInfo ? undefined : path;
}

function hasCompatibleExecution(
  mapping: AvailableTelemetryLink,
  executionKind: string,
): boolean {
  switch (mapping.kind) {
    case "normalized":
      return executionKind === "conversion";
    case "derived":
      return executionKind === "derivation";
    case "simplified":
      return (
        executionKind === "simplification" &&
        mapping.limitations.length > 0 &&
        mapping.provenance.origin === "projection"
      );
    default:
      return true;
  }
}

type MappingExecution = NonNullable<AvailableTelemetryLink["execution"]>;

function isExecutable(
  execution: MappingExecution | undefined,
  sources: readonly string[],
): execution is MappingExecution {
  return (
    !!execution?.id &&
    !!execution.version &&
    !!execution.deterministic &&
    /^[a-f0-9]{64}$/.test(execution.codeHash) &&
    execution.declaredInputs.length !== 0 &&
    execution.declaredInputs.every((input) => sources.includes(input))
  );
}

function assertMappingExecution(
  variableId: string,
  gameId: GameId,
  mapping: AvailableTelemetryLink,
  sources: readonly string[],
  known: KnownInputs,
): void {
  const execution = mapping.execution;
  if (!isExecutable(execution, sources)) {
    throw new Error(`${variableId} ${gameId} lacks executable mapping identity`);
  }
  if (!hasCompatibleExecution(mapping, execution.kind)) {
    throw new Error(
      `${variableId} ${gameId} has incompatible execution contract`,
    );
  }
  for (const input of execution.declaredInputs) {
    if (
      input.startsWith("TelemetryPacket.") &&
      !known.packetFields.has(input.slice("TelemetryPacket.".length))
    ) {
      throw new Error(
        `${variableId} ${gameId} references missing packet input ${input}`,
      );
    }
    const sourcePath = cataloguedSourcePath(gameId, input);
    if (sourcePath && !known.sourcePathsByGame[gameId].has(sourcePath)) {
      throw new Error(
        `${variableId} ${gameId} references missing source input ${input}`,
      );
    }
  }
}

const CONVERTED_KINDS: readonly string[] = [
  "normalized",
  "derived",
  "simplified",
];

function isCompleteReview(
  review: AvailableTelemetryLink["compatibilityReview"],
): boolean {
  return (
    !!review &&
    typeof review.id === "string" &&
    !!review.id.trim() &&
    typeof review.rationale === "string" &&
    !!review.rationale.trim()
  );
}

function assertMappingDocumentation(
  variableId: string,
  gameId: GameId,
  mapping: AvailableTelemetryLink,
): void {
  if (CONVERTED_KINDS.includes(mapping.kind) && !mapping.normalization) {
    throw new Error(
      `${variableId} ${gameId} ${mapping.kind} mapping lacks normalization`,
    );
  }
  if (
    !mapping.provenance.artifact ||
    !mapping.provenance.origin ||
    !Array.isArray(mapping.limitations)
  ) {
    throw new Error(`${variableId} ${gameId} lacks mapping provenance`);
  }
  if (
    mapping.compatibilityReview !== undefined &&
    !isCompleteReview(mapping.compatibilityReview)
  ) {
    throw new Error(`${variableId} ${gameId} has invalid compatibility review`);
  }
}

function mappingSources({
  sources,
}: AvailableTelemetryLink): readonly string[] {
  return Array.isArray(sources) ? sources : Object.values(sources).flat();
}

function assertGameMapping(
  variable: TelemetryVariableDefinition,
  gameId: GameId,
  known: KnownInputs,
): void {
  const mapping = variable.games[gameId];
  if (!mapping) {
    throw new Error(`${variable.id} missing ${gameId} mapping`);
  }
  if (mapping.kind === "unavailable") return;
  const sources = mappingSources(mapping);
  if (sources.length === 0 || sources.some((source) => !source)) {
    throw new Error(`${variable.id} has empty ${gameId} source mapping`);
  }
  assertMappingDocumentation(variable.id, gameId, mapping);
  if (mapping.kind !== "direct") {
    assertMappingExecution(variable.id, gameId, mapping, sources, known);
  } else if (mapping.nativeUnit !== variable.canonicalUnit) {
    throw new Error(
      `${variable.id} ${gameId} direct mapping requires unit conversion`,
    );
  } else if (mapping.execution) {
    throw new Error(`${variable.id} ${gameId} direct mapping has execution`);
  }
  if (sources.some((source) => source.startsWith("RaceIQ.ParserState."))) {
    throw new Error(
      `${variable.id} ${gameId} still uses broad parser-state fallback`,
    );
  }
}

type GameSources = TelemetryCatalogData["sources"][GameId];

function assertSourceCounts(
  gameId: GameId,
  sources: GameSources,
  coverage: TelemetryCatalogData["coverage"]["sourceCounts"][GameId],
): void {
  const expected = coverage.total;
  if (sources.length !== expected) {
    throw new Error(
      `${gameId} source coverage expected ${expected}, found ${sources.length}`,
    );
  }
  for (const sourceKind of [
    "packet",
    "extension",
    "sdk",
    "yaml",
    "setup",
  ] as const) {
    const actual = sources.filter(
      (source) => source.sourceKind === sourceKind,
    ).length;
    if (actual !== coverage[sourceKind]) {
      throw new Error(
        `${gameId} ${sourceKind} coverage expected ${coverage[sourceKind]}, found ${actual}`,
      );
    }
  }
  const recorded = sources.filter(
    (source) => source.recordedByRaceIQ,
  ).length;
  if (recorded !== coverage.recorded) {
    throw new Error(
      `${gameId} recorded coverage expected ${coverage.recorded}, found ${recorded}`,
    );
  }
}

function isFullyLinked(
  source: GameSources[number],
  variableIds: ReadonlySet<string>,
): boolean {
  return (
    !!source.path &&
    !!source.unit &&
    !!source.description &&
    !!source.retention &&
    variableIds.has(source.semanticId)
  );
}

function assertSourceCoverage(
  catalog: TelemetryCatalogData,
  gameId: GameId,
  variableIds: ReadonlySet<string>,
): void {
  const sources = catalog.sources[gameId];
  assertSourceCounts(gameId, sources, catalog.coverage.sourceCounts[gameId]);
  for (const source of sources) {
    if (!isFullyLinked(source, variableIds)) {
      throw new Error(`${gameId} source ${source.path} is not fully linked`);
    }
    if (
      (source.retention === "exact" && !source.recordedByRaceIQ) ||
      (source.retention === "not-recorded" && source.recordedByRaceIQ)
    ) {
      throw new Error(
        `${gameId} source ${source.path} has inconsistent retention`,
      );
    }
  }
}

export function assertTelemetryCatalogComplete(
  catalog: TelemetryCatalogData = TELEMETRY_CATALOG,
): void {
  if (catalog.format !== "raceiq-semantic-telemetry-catalog-v7") {
    throw new Error(`Unexpected catalog format ${catalog.format}`);
  }
  const metadata = catalog.metadata;
  if (
    !metadata.catalogVersion ||
    !metadata.schemaVersion ||
    !metadata.generator.name ||
    !/^[a-f0-9]{64}$/.test(metadata.contentHash)
  ) {
    throw new Error("Telemetry catalog metadata is incomplete");
  }
  if (
    metadata.catalogVersion !== TELEMETRY_CATALOG_VERSION ||
    metadata.schemaVersion !== TELEMETRY_CATALOG_SCHEMA_VERSION ||
    metadata.contentHash !== TELEMETRY_CATALOG_HASH
  ) {
    throw new Error("Generated telemetry catalog constants do not match metadata");
  }
  const normalizedFields = new Set(
    catalog.variables.flatMap((variable) => variable.packetFields ?? []),
  );
  const sourcePathsByGame = Object.fromEntries(
    KNOWN_GAME_IDS.map((gameId) => [
      gameId,
      new Set(catalog.sources[gameId].map((source) => source.path)),
    ]),
  ) as Record<GameId, Set<string>>;
  const groupsById = new Map(catalog.groups.map((group) => [group.id, group]));
  const variableIds = new Set(
    catalog.variables.map((variable) => variable.id),
  );
  const known: KnownInputs = {
    packetFields: normalizedFields,
    sourcePathsByGame,
  };

  const nodeIds = new Set<string>();
  for (const group of catalog.groups) {
    if (nodeIds.has(group.id)) throw new Error(`Duplicate node ${group.id}`);
    nodeIds.add(group.id);
    if (!group.label || !group.description) {
      throw new Error(`${group.id} must declare label and description`);
    }
  }
  for (const variable of catalog.variables) {
    if (nodeIds.has(variable.id)) throw new Error(`Duplicate node ${variable.id}`);
    nodeIds.add(variable.id);
    assertVariableContract(variable);
    const parent = groupsById.get(variable.parentId);
    if (!parent?.children.includes(variable.id)) {
      throw new Error(`${variable.id} has invalid parent ${variable.parentId}`);
    }
    for (const gameId of KNOWN_GAME_IDS) {
      assertGameMapping(variable, gameId, known);
    }
  }

  for (const group of catalog.groups) {
    if (group.parentId) {
      const parent = groupsById.get(group.parentId);
      if (!parent?.children.includes(group.id)) {
        throw new Error(`${group.id} has invalid parent ${group.parentId}`);
      }
    }
    for (const childId of group.children) {
      if (!nodeIds.has(childId)) {
        throw new Error(`${group.id} references missing child ${childId}`);
      }
    }
  }

  for (const gameId of KNOWN_GAME_IDS) {
    assertSourceCoverage(catalog, gameId, variableIds);
  }

  if (normalizedFields.size !== catalog.coverage.normalizedPacketFields) {
    throw new Error(
      `Normalized field coverage expected ${catalog.coverage.normalizedPacketFields}, found ${normalizedFields.size}`,
    );
  }
}

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  CATALOG_FORMAT,
  CATALOG_SCHEMA_VERSION,
  GAME_IDS,
  GENERATOR_NAME,
  IRACING_DIAGNOSTIC,
  IRACING_SESSION_INFO_CAPTURE_DIRECTORY,
  IRACING_SESSION_INFO_SOURCE_FILES,
  PARSER_FILES,
  ROOT,
  TELEMETRY_TYPE_SOURCE_FILES,
} from "./model";
import {
  IRACING_SESSION_INFO_CATALOG_FIELDS,
} from "@raceiq/game-iracing-metadata/session-info/catalog";
import { getSchemaForGame } from "@raceiq/shared/racing/setups/schema";
import { RACE_ENGINEER_CALLOUT_SEMANTIC_IDS } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import {
  assertIRacingSessionInfoCaptureCoverage,
  readIRacingSessionInfoCaptures,
} from "./iracing-session-info-capture";
import {
  ast,
  categoryFor,
  humanize,
  interfaceFields,
  interfaceLeafFields,
  parserOutput,
  unitFor,
  wheelFieldSets,
  slug,
} from "./ast-discovery";
import {
  DESCRIPTION_OVERRIDES,
  SEMANTIC_DEFINITIONS,
  TIRE_IDS,
} from "./semantic-definitions";
import {
  attachChild,
  ensureCategoryGroups,
  nativeFuelUnit,
  packetGameLink,
} from "./packet-mapping";
import {
  IRACING_SDK_ALIASES,
  addDefinedVariable,
  addExtensionVariable,
  addIRacingRawYamlSource,
  addIRacingYamlField,
  addSetupFileVariable,
  canonicalIRacingUnit,
  generalizeIRacingDescription,
  iRacingFreshness,
  inferredIRacingUnit,
  extensionFieldSets,
  extensionFields,
  unavailableGames,
  normalizedSemantic,
  normalizedLink,
  addSource,
} from "./extension-mapping";
import {
  addCrossSourceProjections,
  addSectorDerivedVariables,
  contentHash,
  enrichCatalogContracts,
  telemetryCatalogSourceHash,
} from "./contract-enrichment";
import type {
  AvailableLink,
  BuiltTelemetryCatalog,
  CatalogGroup,
  CatalogMetadata,
  CatalogProvenance,
  CatalogVariable,
  GameId,
  GameLink,
  ParserOutput,
  SourceVariable,
} from "./model";
// Orchestrates source discovery and catalog assembly.
const CATALOG_GENERATOR_SOURCE_FILES = [
  "packages/tooling-catalog/src/root.ts",
"packages/tooling-catalog/src/catalog/ast-discovery.ts",
"packages/tooling-catalog/src/catalog/builder.ts",
"packages/tooling-catalog/src/catalog/cli.ts",
"packages/tooling-catalog/src/catalog/contract-enrichment.ts",
"packages/tooling-catalog/src/catalog/contract-inference.ts",
"packages/tooling-catalog/src/catalog/contract-provenance.ts",
"packages/tooling-catalog/src/catalog/derived-projections.ts",
"packages/tooling-catalog/src/catalog/extension-field-mapping.ts",
"packages/tooling-catalog/src/catalog/extension-mapping.ts",
"packages/tooling-catalog/src/catalog/extension-metadata.ts",
"packages/tooling-catalog/src/catalog/generate-telemetry-catalog.ts",
"packages/tooling-catalog/src/catalog/iracing-mapping.ts",
"packages/tooling-catalog/src/catalog/iracing-session-info-capture.ts",
"packages/tooling-catalog/src/catalog/model.ts",
"packages/tooling-catalog/src/catalog/packet-mapping.ts",
"packages/tooling-catalog/src/catalog/rendering.ts",
"packages/tooling-catalog/src/catalog/semantic-definitions-competitor.ts",
"packages/tooling-catalog/src/catalog/semantic-definitions-extended.ts",
"packages/tooling-catalog/src/catalog/semantic-definitions-live.ts",
"packages/tooling-catalog/src/catalog/semantic-definitions.ts",
"packages/tooling-catalog/src/catalog/semantic-metadata.ts",
"packages/tooling-catalog/src/catalog/setup-link-mapping.ts",
] as const;

export async function buildTelemetryCatalog(): Promise<{
  catalog: BuiltTelemetryCatalog;
  provenance: CatalogProvenance;
}> {
  const iracingSessionInfoCaptures =
    await readIRacingSessionInfoCaptures(
      IRACING_SESSION_INFO_CAPTURE_DIRECTORY,
    );
  assertIRacingSessionInfoCaptureCoverage(
    iracingSessionInfoCaptures,
    IRACING_SESSION_INFO_CATALOG_FIELDS,
  );
  const iracingSessionInfoCaptureArtifacts =
    iracingSessionInfoCaptures.map(
      ({ fileName }) =>
        `data/diagnostics/iracing-session-info/${fileName}`,
    );
  const [
    typesSource,
    f1TypesSource,
    kunosTypesSource,
    iracingTypesSource,
    lmuTypesSource,
  ] = await Promise.all(
    TELEMETRY_TYPE_SOURCE_FILES.map(async (path) =>
      (await readFile(resolve(ROOT, path), "utf8")).replace(/\r\n?/g, "\n"),
    ),
  );
  const typesTree = ast(typesSource);
  const f1TypesTree = ast(f1TypesSource);
  const kunosTypesTree = ast(kunosTypesSource);
  const iracingTypesTree = ast(iracingTypesSource);
  const lmuTypesTree = ast(lmuTypesSource);
  const packetFields = interfaceFields(
    typesSource,
    typesTree,
    "TelemetryPacket",
  ).filter((field) => !["gameId", "f1", "acc", "iracing", "lmu", "ams2", "gt7", "raceroom"].includes(field.name));
  const packetFieldNames = packetFields.map((field) => field.name);
  const packetSets = wheelFieldSets(packetFieldNames);

  const parserOutputs = Object.fromEntries(
    await Promise.all(
      GAME_IDS.map(async (gameId) => [gameId, await parserOutput(gameId)]),
    ),
  ) as Record<GameId, ParserOutput>;

  const groups = new Map<string, CatalogGroup>();
  const variables = new Map<string, CatalogVariable>();
  ensureCategoryGroups(groups);

  const inventories: Record<GameId, SourceVariable[]> = {
    "fm-2023": [],
    "f1-2025": [],
    acc: [],
    "ac-evo": [],
    iracing: [],
    lmu: [],
    ams2: [],
    gt7: [],
    raceroom: [],
  };
  for (const set of packetSets) {
    const semantic = normalizedSemantic(set);
    const semanticDefinition = SEMANTIC_DEFINITIONS[semantic.id];
    const fieldInfo = packetFields.find((field) => field.name === set.fields[0]);
    const inferredUnit =
      set.key === "Fuel"
        ? "game-native"
        : unitFor(set.key, fieldInfo?.type);
    const unit = semanticDefinition?.canonicalUnit ?? inferredUnit;
    const description =
      semanticDefinition?.description ??
      (TIRE_IDS[set.key]?.[0] === "tire.temperature.surface.representative"
        ? "Common one-value-per-tire temperature. Mapping may be native or a documented average of detailed channels."
        : DESCRIPTION_OVERRIDES[set.key] ??
          fieldInfo?.description ??
          `${humanize(set.key)} reported by normalized RaceIQ telemetry.`);
    const gameLinks = Object.fromEntries(
      GAME_IDS.map((gameId) => {
        const link = packetGameLink(
          gameId,
          set,
          parserOutputs[gameId],
          set.key === "Fuel" ? nativeFuelUnit(gameId) : unit,
        );
        return [gameId, link];
      }),
    ) as Record<GameId, GameLink>;

    const variable: CatalogVariable = {
      id: semantic.id,
      label: semantic.label,
      description,
      parentId: semanticDefinition?.parentId ?? semantic.parentId,
      canonicalUnit: unit,
      shape: semanticDefinition?.shape ?? set.shape,
      packetFields: set.fields,
      games: gameLinks,
    };
    const existingPacketFields = variables.get(variable.id)?.packetFields ?? [];
    variable.packetFields = [
      ...new Set([...existingPacketFields, ...(variable.packetFields ?? [])]),
    ];
    variables.set(variable.id, variable);
    attachChild(groups, variable.parentId, variable.id);

    for (const gameId of GAME_IDS) {
      for (const field of set.fields) {
        if (!parserOutputs[gameId].properties.has(field)) continue;
        addSource(inventories, gameId, {
          path: `TelemetryPacket.${field}`,
          label: humanize(field),
          unit:
            gameId === "fm-2023" && set.key.startsWith("TireTemp")
              ? "°F"
              : unit,
          dataType: fieldInfo?.type ?? "unknown",
          count: 1,
          description:
            DESCRIPTION_OVERRIDES[set.key] ??
            fieldInfo?.description ??
            `${humanize(field)} emitted by ${gameId} parser.`,
          semanticId:
            gameId === "fm-2023" && set.key === "TireSlipAngle"
              ? "tires.normalized-tire-slip-angle"
              : variable.id,
          sourceKind: "packet",
          recordedByRaceIQ: true,
          retention: "exact",
        });
      }
    }
  }

  const frameTimeSource = "extendedRaceIQ.frameTimeMs";
  addDefinedVariable(
    variables,
    groups,
    "timing.frame-time-ms",
    Object.fromEntries(GAME_IDS.map((gameId) => [gameId, {
      kind: "direct",
      nativeUnit: "ms",
      sources: [frameTimeSource],
      freshness: "continuous",
      description: "RaceIQ records frame acquisition UTC for new captures; historical captures may lack it.",
      provenance: { origin: "parser", artifact: "packages/backend-core/session-capture/frame-time.ts" },
    }])) as Record<GameId, GameLink>,
  );
  for (const gameId of GAME_IDS) {
    addSource(inventories, gameId, {
      path: frameTimeSource,
      label: "Frame Time Ms",
      unit: "ms",
      dataType: "number",
      count: 1,
      description: "RaceIQ frame acquisition UTC; absent in historical captures.",
      semanticId: "timing.frame-time-ms",
      sourceKind: "extension",
      recordedByRaceIQ: true,
      retention: "exact",
    });
  }

  const f1Fields = extensionFieldSets(extensionFields(
    interfaceLeafFields(f1TypesSource, f1TypesTree, "F1ExtendedData"),
    "f1",
  ));
  const accFields = extensionFieldSets(extensionFields(
    interfaceLeafFields(
      kunosTypesSource,
      kunosTypesTree,
      "KunosExtendedData",
      new Set(["AcEvoExtendedData"]),
    ).filter(
      (field) => field.name !== "acEvo",
    ),
    "acc",
  ));
  const acEvoFields = extensionFieldSets(extensionFields(
    interfaceLeafFields(
      kunosTypesSource,
      kunosTypesTree,
      "AcEvoExtendedData",
    ),
    "acc.acEvo",
  ));
  const iracingFields = extensionFieldSets(extensionFields(
    interfaceLeafFields(
      iracingTypesSource,
      iracingTypesTree,
      "IRacingExtendedData",
    ),
    "iracing",
  ));
  const lmuFields = extensionFieldSets(extensionFields(
    interfaceLeafFields(
      lmuTypesSource,
      lmuTypesTree,
      "LMUExtendedData",
    ),
    "lmu",
  ));

  for (const field of f1Fields) {
    addExtensionVariable(variables, groups, inventories, "f1-2025", field);
  }
  for (const field of accFields) {
    addExtensionVariable(variables, groups, inventories, "acc", field);
    addExtensionVariable(variables, groups, inventories, "ac-evo", field);
  }
  for (const field of acEvoFields) {
    addExtensionVariable(variables, groups, inventories, "ac-evo", field);
  }
  for (const field of iracingFields) {
    addExtensionVariable(variables, groups, inventories, "iracing", field);
  }
  for (const field of lmuFields) {
    addExtensionVariable(variables, groups, inventories, "lmu", field);
  }
  const lmuOpponentChannels = [
    ["identity.competitor.driver-name", "text", "driverName", false],
    ["identity.competitor.car-name", "text", "vehicleName", false],
    ["identity.competitor.vehicle-class", "text", "vehicleClass", false],
    ["race.competitor.total-laps", "count", "totalLaps", false],
    ["race.competitor.current-lap-number", "count", "totalLaps", true],
    ["race.competitor.scoring-time", "s", "LMU.ScoringInfo.currentElapsedTime", false],
    ["race.competitor.position", "count", "place", false],
    ["race.competitor.class-position", "count", "place,vehicleClass", true],
    ["race.competitor.current-sector", "index", "sector", false],
    ["race.competitor.count-lap-flag", "index", "countLapFlag", false],
    ["race.competitor.best-sector-1", "s", "bestSector1", false],
    ["race.competitor.best-sector-2-cumulative", "s", "bestSector2", false],
    ["race.competitor.last-sector-1", "s", "lastSector1", false],
    ["race.competitor.last-sector-2-cumulative", "s", "lastSector2", false],
    ["race.competitor.current-sector-1", "s", "currentSector1", false],
    ["race.competitor.current-sector-2-cumulative", "s", "currentSector2", false],
    ["race.competitor.best-lap-time", "s", "bestLapTime", false],
    ["race.competitor.last-lap-time", "s", "lastLapTime", false],
    ["race.competitor.lap-start-time", "s", "lapStartElapsedTime", false],
    ["race.competitor.lap-distance", "m", "lapDistance", false],
    ["race.competitor.time-into-lap-estimate", "s", "timeIntoLap", false],
    ["race.competitor.estimated-lap-time", "s", "estimatedLapTime", false],
    ["race.competitor.lap-fraction", "fraction", "lapDistance,LMU.ScoringInfo.lapDistance", true],
    ["fuel.competitor.ambiguous-fuel-fraction", "fraction", "fuelFraction", true],
    ["motion.competitor.position.x", "m", "position.x", false],
    ["motion.competitor.position.y", "m", "position.y", false],
    ["motion.competitor.position.z", "m", "position.z", false],
    ["motion.competitor.local-velocity.x", "m/s", "localVelocity.x", false],
    ["motion.competitor.local-velocity.y", "m/s", "localVelocity.y", false],
    ["motion.competitor.local-velocity.z", "m/s", "localVelocity.z", false],
    ["motion.competitor.speed", "m/s", "localVelocity", true],
    ["motion.competitor.orientation", "matrix", "orientation", false],
    ["motion.competitor.yaw", "rad", "orientation", true],
    ["race.competitor.pit-stop-count", "count", "pitStopCount", false],
    ["race.competitor.time-behind-next", "s", "timeBehindNext", false],
    ["race.competitor.time-behind-leader", "s", "timeBehindLeader", false],
    ["race.competitor.laps-behind-next", "count", "lapsBehindNext", false],
    ["race.competitor.laps-behind-leader", "count", "lapsBehindLeader", false],
    ["race.competitor.in-pits", "boolean", "inPits", false],
    ["race.competitor.pit-state", "enum", "pitState", false],
    ["race.competitor.server-scored", "boolean", "serverScored", false],
  ] as const;
  const lmuOpponentNormalizations: Record<string, string> = {
    "race.competitor.current-lap-number": "completedLaps + 1",
    "race.competitor.class-position": "1 + count of positive same-class positions lower than native position",
    "race.competitor.lap-fraction": "lapDistance / trackLength when both are finite and lapDistance is within track length",
    "fuel.competitor.ambiguous-fuel-fraction": "unsigned 8-bit native value / 255",
    "motion.competitor.speed": "magnitude of local velocity vector",
    "motion.competitor.yaw": "atan2(-orientation[2], orientation[8]) when finite and nonzero",
  };
  for (const [id, unit, nativeFields, derived] of lmuOpponentChannels) {
    const definition = SEMANTIC_DEFINITIONS[id];
    if (!definition) throw new Error(`Missing semantic definition ${id}`);
    const source = `LMU.ScoringSnapshot.${id}`;
    const variable: CatalogVariable = variables.get(id) ?? {
      id,
      ...definition,
      games: unavailableGames("No equivalent opponent scoring snapshot source is currently identified for this game."),
    };
    const arraySources = variable.games.lmu.kind === "unavailable" ? [] : [...variable.games.lmu.sources as string[]];
    variable.games.lmu = {
      kind: derived ? "derived" : "direct",
      nativeUnit: unit,
      sources: [...arraySources, source],
      freshness: "continuous",
      ...(derived
        ? {
            normalization:
              id === "race.competitor.current-lap-number"
                ? "completedLapsPlusOne: completed laps + 1"
                : id === "race.competitor.class-position"
                  ? "nativeClassPlace: count same-class places below native place + 1"
                  : id === "race.competitor.lap-fraction"
                    ? "distanceFraction: valid lap distance / valid track length"
                    : id === "fuel.competitor.ambiguous-fuel-fraction"
                      ? "byteFraction: native byte / 255"
                      : id === "motion.competitor.speed"
                        ? "localVelocityMagnitude: hypot of finite velocity components"
                        : id === "motion.competitor.yaw"
                          ? "yawFromOrientationMatrix: atan2(-orientation[2], orientation[8]) when orientation is finite and nonzero"
                          : undefined,
          }
        : {}),
      description: `${derived ? "Derived from" : "Read from"} native LMU scoring data: ${nativeFields}.`,
      ...(derived ? { normalization: lmuOpponentNormalizations[id] } : {}),
      provenance: { origin: derived ? "derivation" : "parser", artifact: "packages/capture-formats/src/lmu/opponent-snapshot.ts" },
    };
    variables.set(id, variable);
    attachChild(groups, definition.parentId, id);
    addSource(inventories, "lmu", {
      path: source,
      label: definition.label,
      unit,
      dataType: unit === "text" ? "string" : unit === "matrix" ? "number[]" : unit === "boolean" ? "boolean" : "number",
      count: unit === "matrix" ? 9 : 1,
      description: `${definition.description} Per-competitor scoring snapshot.`,
      semanticId: id,
      sourceKind: "extension",
      recordedByRaceIQ: true,
      retention: "exact",
    });
  }
  for (const gameId of ["acc", "ac-evo"] as const) {
    for (const section of getSchemaForGame(gameId)) {
      for (const field of section.fields) {
        addSetupFileVariable(
          variables,
          groups,
          inventories,
          gameId,
          field,
        );
      }
    }
  }

  const diagnostic = JSON.parse(await readFile(IRACING_DIAGNOSTIC, "utf8")) as {
    format: string;
    variables: {
      name: string;
      type: string;
      count: number;
      unit: string;
      description: string;
      recordedByRaceIQ?: boolean;
    }[];
    raceIQSelected?: { present?: string[] };
  };
  if (diagnostic.format !== "raceiq-iracing-all-vars-v1") {
    throw new Error(`Unexpected iRacing diagnostic format ${diagnostic.format}`);
  }
  // Disk-only IBT channels are absent from the captured live SDK inventory.
  const diskOnly = new Set(["Lat", "Lon", "Alt"]);
  const ibtRetained = new Set([...diskOnly, "dcBrakeBias"]);
  for (const [name, type, unit, description] of [
    ["Lat", "double", "deg", "Recorded vehicle latitude; available only in native IBT telemetry."],
    ["Lon", "double", "deg", "Recorded vehicle longitude; available only in native IBT telemetry."],
    ["Alt", "float", "m", "Recorded vehicle altitude; available only in native IBT telemetry."],
    ["dcBrakeBias", "float", "", "In car brake bias adjustment"],
  ]) {
    if (!diagnostic.variables.some((variable) => variable.name === name)) {
      diagnostic.variables.push({ name, type, unit, description, count: 1 });
    }
  }
  const selected = new Set(diagnostic.raceIQSelected?.present ?? []);
  const existingIRacingSources = new Map<string, string>();
  for (const variable of variables.values()) {
    const link = variable.games.iracing;
    if (link.kind === "unavailable") continue;
    const sources = Array.isArray(link.sources)
      ? link.sources
      : Object.values(link.sources).flat();
    for (const source of sources) {
      if (source.startsWith("iRacing.")) {
        existingIRacingSources.set(source.slice("iRacing.".length), variable.id);
      }
    }
  }

  const rawByName = new Map(
    diagnostic.variables.map((variable) => [variable.name, variable]),
  );
  const consumed = new Set<string>();
  const wheels = ["LF", "RF", "LR", "RR"] as const;

  for (const raw of diagnostic.variables) {
    if (consumed.has(raw.name)) continue;
    const existingSemantic =
      IRACING_SDK_ALIASES[raw.name] ??
      existingIRacingSources.get(raw.name);
    if (existingSemantic) {
      if (!variables.has(existingSemantic)) {
        const definition = SEMANTIC_DEFINITIONS[existingSemantic];
        if (!definition) {
          throw new Error(
            `Missing semantic definition for iRacing SDK alias ${raw.name}`,
          );
        }
        variables.set(existingSemantic, {
          id: existingSemantic,
          ...definition,
          games: unavailableGames(
            "No equivalent source value is currently identified for this parser.",
          ),
        });
        attachChild(groups, definition.parentId, existingSemantic);
      }
      const semantic = variables.get(existingSemantic)!;
      const link = semantic.games.iracing;
      const sdkSource = `iRacing.${raw.name}`;
      const fuelPercentFraction = raw.name === "FuelLevelPct";
      const lapFraction = raw.name === "LapDistPct";
      const pitRoadBoolean = raw.name === "CarIdxOnPitRoad";
      if (link.kind === "unavailable") {
        const nativeUnit = inferredIRacingUnit(raw, semantic);
        const needsUnitNormalization =
          fuelPercentFraction ||
          lapFraction ||
          pitRoadBoolean ||
          canonicalIRacingUnit(nativeUnit) !== semantic.canonicalUnit;
        semantic.games.iracing = {
          kind: needsUnitNormalization ? "normalized" : "direct",
          nativeUnit,
          sources: [sdkSource],
          freshness: iRacingFreshness(raw.name),
          ...(needsUnitNormalization
            ? {
                normalization: fuelPercentFraction
                  ? "fraction * 100"
                  : lapFraction
                    ? "retain SDK 0-1 value as lap fraction"
                    : pitRoadBoolean
                      ? "true = on pit road; false = not on pit road"
                      : `convert ${nativeUnit} to ${semantic.canonicalUnit}`,
              }
            : {}),
          description: diskOnly.has(raw.name)
            ? "Native iRacing disk-only variable; available when the replay source contains IBT data."
            : "Native iRacing SDK variable linked to shared semantic value.",
        };
      } else if (Array.isArray(link.sources) && !link.sources.includes(sdkSource)) {
        link.sources.push(sdkSource);
        if (lapFraction) {
          link.kind = "normalized";
          link.nativeUnit = "fraction";
          link.normalization = "clamp SDK 0-1 lap distance to 0-1 fraction";
        }
      }
      consumed.add(raw.name);
      addSource(inventories, "iracing", {
        path: raw.name,
        label: humanize(raw.name),
        unit: inferredIRacingUnit(raw, semantic),
        dataType: raw.type,
        count: raw.count,
        description: raw.description,
        semanticId: existingSemantic,
        sourceKind: "sdk",
        recordedByRaceIQ: selected.has(raw.name) || ibtRetained.has(raw.name),
        retention: selected.has(raw.name) || ibtRetained.has(raw.name) ? "exact" : "not-recorded",
      });
      continue;
    }

    const corner = raw.name.match(/^(LF|RF|LR|RR)(.+)$/);
    let members = [raw];
    let semanticName = raw.name;
    let shape: CatalogVariable["shape"] =
      raw.count > 1 ? "array" : "scalar";
    let sourceShape: AvailableLink["sources"] = [`iRacing.${raw.name}`];
    if (corner) {
      const suffix = corner[2];
      const candidates = wheels.map((wheel) => rawByName.get(`${wheel}${suffix}`));
      if (candidates.every(Boolean)) {
        members = candidates as typeof diagnostic.variables;
        semanticName = suffix;
        shape = "per-wheel";
        sourceShape = Object.fromEntries(
          wheels.map((wheel, index) => [
            wheel,
            [`iRacing.${members[index].name}`],
          ]),
        );
      }
    }
    for (const member of members) consumed.add(member.name);

    const category = categoryFor(`${semanticName} ${raw.description}`);
    const id = `${category}.${slug(semanticName)}`;
    const description = generalizeIRacingDescription(raw.description);
    const unit = inferredIRacingUnit(raw);
    const canonicalUnit = canonicalIRacingUnit(unit);
    const definition = SEMANTIC_DEFINITIONS[id];
    let variable = variables.get(id);
    if (!variable) {
      variable = {
        id,
        label: definition?.label ?? humanize(semanticName),
        description: definition?.description ?? description,
        parentId: definition?.parentId ?? category,
        canonicalUnit: definition?.canonicalUnit ?? canonicalUnit,
        shape: definition?.shape ?? shape,
        games: unavailableGames(
          "No equivalent source variable is currently identified for this parser.",
        ),
      };
      variables.set(id, variable);
      attachChild(groups, variable.parentId, id);
    }

    const existing = variable.games.iracing;
    if (existing.kind === "unavailable") {
      const needsUnitNormalization = unit !== variable.canonicalUnit;
      variable.games.iracing = {
        kind: needsUnitNormalization ? "normalized" : "direct",
        nativeUnit: unit,
        sources: sourceShape,
        freshness: iRacingFreshness(raw.name),
        ...(needsUnitNormalization
          ? {
              normalization:
                canonicalIRacingUnit(unit) === variable.canonicalUnit
                  ? `normalize unit notation ${unit} to ${variable.canonicalUnit}`
                  : `convert ${unit} to ${variable.canonicalUnit}`,
            }
          : {}),
        description: members.every((member) => selected.has(member.name))
          ? "Native iRacing SDK source recorded by RaceIQ."
          : "Native iRacing SDK source; catalogued but not selected in current RaceIQ source frame.",
      };
    } else if (Array.isArray(existing.sources) && Array.isArray(sourceShape)) {
      for (const source of sourceShape) {
        if (!existing.sources.includes(source)) existing.sources.push(source);
      }
    } else if (!Array.isArray(existing.sources) && !Array.isArray(sourceShape)) {
      for (const [key, sources] of Object.entries(sourceShape)) {
        const target = existing.sources[key] ?? [];
        for (const source of sources) {
          if (!target.includes(source)) target.push(source);
        }
        existing.sources[key] = target;
      }
    } else {
      const existingSources = Array.isArray(existing.sources)
        ? existing.sources
        : Object.values(existing.sources).flat();
      const newSources = Array.isArray(sourceShape)
        ? sourceShape
        : Object.values(sourceShape).flat();
      existing.sources = [...new Set([...existingSources, ...newSources])];
    }
    for (const member of members) {
      addSource(inventories, "iracing", {
        path: member.name,
        label: humanize(member.name),
        unit: inferredIRacingUnit(member, variable),
        dataType: member.type,
        count: member.count,
        description: member.description,
        semanticId: id,
        sourceKind: "sdk",
        recordedByRaceIQ: selected.has(member.name),
        retention: selected.has(member.name) ? "exact" : "not-recorded",
      });
    }
  }
  addIRacingRawYamlSource(variables, groups, inventories);

  for (const field of IRACING_SESSION_INFO_CATALOG_FIELDS) {
    addIRacingYamlField(variables, groups, inventories, field);
  }

  addCrossSourceProjections(variables, groups);
  const semanticCapabilityIds = new Set([...RACE_ENGINEER_CALLOUT_SEMANTIC_IDS, "timing.sector.current-lap.times"]);
  for (const id of semanticCapabilityIds) {
    if (id === "timing.sector.current-lap.times") continue;
    if (variables.has(id)) continue;
    const definition = SEMANTIC_DEFINITIONS[id];
    if (!definition) continue;
    const variable: CatalogVariable = { id, ...definition, games: unavailableGames("No source mapping is currently exposed by RaceIQ.") };
    variables.set(id, variable);
    attachChild(groups, variable.parentId, id);
  }
  addSectorDerivedVariables(variables, groups);

  for (const variable of variables.values()) {
    variable.games.raceroom ??= {kind: "unavailable", reason: "source-not-provided", description: "RaceRoom does not expose this channel."};
    variable.games.ams2 ??= {kind: "unavailable", reason: "source-not-provided", description: "AMS2 stable shared-memory prefix does not provide this semantic."};
  }
  for (const [semantic, path, unit] of [
    ["timing.track-length", "raceroom.trackLengthM", "m"],
    ["timing.lap-fraction", "raceroom.lapFraction", "fraction"],
    ["race.on-pit-road", "raceroom.inPits", "boolean"],
    ["session.session-type", "raceroom.sessionType", "text"],
  ] as const) {
    const variable = variables.get(semantic);
    if (!variable) continue;
    variable.games.raceroom = {kind: "direct", nativeUnit: unit, sources: [path], freshness: "continuous", description: "RaceRoom shared memory"};
    addSource(inventories, "raceroom", {path, label: path, semanticId: semantic, unit, dataType: unit === "boolean" ? "boolean" : unit === "text" ? "string" : "number", description: "RaceRoom shared memory", sourceKind: "extension", recordedByRaceIQ: true, retention: "exact"});
  }

  for (const [semantic, path, unit] of [
    ["timing.track-length", "ams2.trackLengthM", "m"],
    ["race.on-pit-road", "ams2.inPits", "boolean"],
    ["session.session-type", "ams2.sessionType", "text"],
  ] as const) {
    const variable = variables.get(semantic);
    if (variable) {
      variable.games.ams2 = {kind: "direct", nativeUnit: unit, sources: [path], freshness: "continuous", description: "Recorded AMS2 shared-memory value"};
      // Other game extension paths are read via their own mappings; they are not packet fields.
      addSource(inventories, "ams2", {path, label: path, semanticId: semantic, unit, dataType: unit === "boolean" ? "boolean" : unit === "text" ? "string" : "number", description: "AMS2 recorded shared-memory extension", sourceKind: "extension", recordedByRaceIQ: true, retention: "exact"});
    }
  }

  for (const [semantic, path, description] of [
    ["damage.aero-damage", "ams2.aeroDamage", "AMS2 native aero damage fraction."],
    ["damage.engine-damage", "ams2.engineDamage", "AMS2 native engine damage fraction."],
    ["damage.suspension-damage", "ams2.suspensionDamage", "AMS2 native suspension damage fractions, FL/FR/RL/RR."],
    ["damage.brakes-damage", "ams2.brakeDamage", "AMS2 native brake damage fractions, FL/FR/RL/RR."],
  ] as const) {
    const variable = variables.get(semantic);
    if (!variable) continue;
    variable.games.ams2 = normalizedLink("fraction", [path], "fraction * 100", description);
    addSource(inventories, "ams2", {path, label: path, semanticId: semantic, unit: "fraction", dataType: "number", description, sourceKind: "extension", recordedByRaceIQ: true, retention: "exact"});
  }
  const finishStatus = variables.get("race.finish-status");
  if (finishStatus) {
    const description = "AMS2 mRaceState mapped to finish status: finished 1, retired or DNF 2, disqualified 3, otherwise 0.";
    finishStatus.games.ams2 = { kind: "direct", nativeUnit: "enum", sources: ["ams2.finishStatus"], freshness: "continuous", description };
    addSource(inventories, "ams2", {path: "ams2.finishStatus", label: "ams2.finishStatus", semanticId: "race.finish-status", unit: "enum", dataType: "number", description, sourceKind: "extension", recordedByRaceIQ: true, retention: "exact"});
  }

  for (const group of groups.values()) {
    if (group.parentId) attachChild(groups, group.parentId, group.id);
    group.children.sort();
  }
  for (const gameId of GAME_IDS) {
    inventories[gameId].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }

  const sourceCounts = Object.fromEntries(
    GAME_IDS.map((gameId) => [
      gameId,
      {
        total: inventories[gameId].length,
        packet: inventories[gameId].filter((item) => item.sourceKind === "packet").length,
        extension: inventories[gameId].filter((item) => item.sourceKind === "extension").length,
        sdk: inventories[gameId].filter((item) => item.sourceKind === "sdk").length,
        yaml: inventories[gameId].filter((item) => item.sourceKind === "yaml").length,
        setup: inventories[gameId].filter((item) => item.sourceKind === "setup").length,
        recorded: inventories[gameId].filter((item) => item.recordedByRaceIQ).length,
      },
    ]),
  ) as BuiltTelemetryCatalog["coverage"]["sourceCounts"];
  enrichCatalogContracts(variables, inventories);

  const provenanceArtifacts = new Set<string>();
  for (const variable of variables.values()) {
    for (const mapping of Object.values(variable.games)) {
      if (mapping.kind === "unavailable") continue;
      if (!mapping.provenance) {
        throw new Error(`Missing telemetry catalog provenance for ${variable.id}`);
      }
      provenanceArtifacts.add(mapping.provenance.artifact);
    }
  }
  const sourceHashes = Object.fromEntries(
    await Promise.all(
      [...provenanceArtifacts].sort().map(async (artifact) => [
        artifact,
        telemetryCatalogSourceHash(
          await readFile(resolve(ROOT, artifact), "utf8"),
        ),
      ]),
    ),
  );
  const generatorSourceHash = telemetryCatalogSourceHash(
    (
      await Promise.all(
        CATALOG_GENERATOR_SOURCE_FILES.map((artifact) =>
          readFile(resolve(ROOT, artifact), "utf8"),
        ),
      )
    ).join("\n"),
  );

  const metadataWithoutHash: Omit<CatalogMetadata, "contentHash"> = {
    catalogVersion: CATALOG_SCHEMA_VERSION,
    schemaVersion: CATALOG_SCHEMA_VERSION,
    generator: { name: GENERATOR_NAME },
  };
  const catalogWithoutHash: Omit<BuiltTelemetryCatalog, "metadata"> & {
    metadata: Omit<CatalogMetadata, "contentHash">;
  } = {
    format: CATALOG_FORMAT,
    metadata: metadataWithoutHash,
    generatedFrom: [
      ...CATALOG_GENERATOR_SOURCE_FILES,
      ...TELEMETRY_TYPE_SOURCE_FILES,
      "packages/shared/racing/setups/schema.ts",
      "packages/shared/racing/setups/catalog/groups.ts",
      "packages/shared/racing/setups/catalog/concepts.ts",
      "packages/shared/racing/setups/catalog/parser-source-mappings.ts",
      "packages/shared/racing/setups/catalog/file-source-mappings.ts",
      ...IRACING_SESSION_INFO_SOURCE_FILES,
      ...Object.values(PARSER_FILES),
      "data/diagnostics/iracing-all-vars-2026-07-29T02-06-39-162Z.json",
      ...iracingSessionInfoCaptureArtifacts,
    ],
    groups: [...groups.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    variables: [...variables.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    sources: inventories,
    coverage: {
      normalizedPacketFields: packetFieldNames.length,
      semanticVariables: variables.size,
      sourceCounts,
    },
  };

  return {
    catalog: {
      ...catalogWithoutHash,
      metadata: {
        ...metadataWithoutHash,
        contentHash: contentHash(catalogWithoutHash),
      },
    },
    provenance: { generatorSourceHash, sourceHashes },
  };
}

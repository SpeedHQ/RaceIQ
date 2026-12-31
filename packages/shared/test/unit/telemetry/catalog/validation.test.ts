import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { TelemetryCatalogData, TelemetryLinkKind, TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { assertTelemetryCatalogComplete } from "@raceiq/shared/telemetry/catalog/validation";

type Fields = Record<string, unknown>;

function variableWhere(matches: (variable: TelemetryVariableDefinition) => boolean): TelemetryVariableDefinition {
  const variable = TELEMETRY_CATALOG.variables.find(matches);
  if (!variable) throw new Error("The catalog has no variable for this case");
  return variable;
}

function changeCatalog(changes: Fields): TelemetryCatalogData {
  return { ...TELEMETRY_CATALOG, ...changes } as TelemetryCatalogData;
}

function changeVariable(variable: TelemetryVariableDefinition, changes: Fields): TelemetryCatalogData {
  return changeCatalog({ variables: TELEMETRY_CATALOG.variables.map((entry) => entry === variable ? { ...entry, ...changes } : entry) });
}

/** The catalog with one game's mapping of the given kind changed, and the start of the error it should give. */
function changeMapping(kind: TelemetryLinkKind, changes: (mapping: Fields & { execution: Fields }) => Fields, games: readonly GameId[] = KNOWN_GAME_IDS) {
  for (const gameId of games) {
    const variable = TELEMETRY_CATALOG.variables.find((entry) => entry.games[gameId].kind === kind);
    if (!variable) continue;
    const mapping = variable.games[gameId] as unknown as Fields & { execution: Fields };
    return {
      catalog: changeVariable(variable, { games: { ...variable.games, [gameId]: { ...mapping, ...changes(mapping) } } }),
      subject: `${variable.id} ${gameId}`,
    };
  }
  throw new Error(`The catalog has no ${kind} mapping`);
}

const readsOnly = (input: string) => (mapping: Fields & { execution: Fields }) => ({
  sources: [input],
  execution: { ...mapping.execution, declaredInputs: [input] },
});

describe("telemetry catalog validation", () => {
  test.each([
    ["another format", { format: "v0" }, "Unexpected catalog format v0"],
    ["no version", { metadata: { ...TELEMETRY_CATALOG.metadata, catalogVersion: "" } }, "Telemetry catalog metadata is incomplete"],
    ["a different content hash", { metadata: { ...TELEMETRY_CATALOG.metadata, contentHash: "0".repeat(64) } }, "Generated telemetry catalog constants do not match metadata"],
  ])("rejects a catalog with %s", (_problem, changes, message) => {
    expect(() => assertTelemetryCatalogComplete(changeCatalog(changes))).toThrow(message);
  });

  test.each([
    ["scalar values with a count", "scalar", { cardinality: { kind: "fixed", count: 2 } }, "has incompatible cardinality or ordering"],
    ["scalar values with a structured schema", "scalar", { structuredSchema: { indices: [], fields: [] } }, "has incompatible cardinality or ordering"],
    ["wheels in another order", "per-wheel", { ordering: ["FR", "FL", "RL", "RR"] }, "has incompatible cardinality or ordering"],
    ["a vector without three axes", "scalar", { shape: "vector", cardinality: { kind: "fixed", count: 2 }, ordering: ["x", "y", "z"] }, "has incompatible cardinality or ordering"],
    ["an unordered array", "array", { ordering: [] }, "has incompatible cardinality or ordering"],
    ["an array with a negative minimum", "array", { cardinality: { kind: "variable", min: -1 } }, "has invalid cardinality"],
    ["a range that ends before it starts", "scalar", { range: { min: 2, max: 1 } }, "has invalid range"],
    ["a missing label and a bad range", "scalar", { label: "", range: { min: 2, max: 1 } }, "must declare label, unit, and description"],
  ])("rejects %s", (_problem, shape, changes, message) => {
    const variable = variableWhere((entry) => entry.shape === shape);
    expect(() => assertTelemetryCatalogComplete(changeVariable(variable, changes))).toThrow(`${variable.id} ${message}`);
  });

  test.each([
    ["a direct mapping in another unit", changeMapping("direct", () => ({ nativeUnit: "another unit", execution: {} })), "direct mapping requires unit conversion"],
    ["a direct mapping that runs code", changeMapping("direct", () => ({ execution: {} })), "direct mapping has execution"],
    ["a derived mapping without an explanation", changeMapping("derived", () => ({ normalization: "" })), "derived mapping lacks normalization"],
    ["a mapping without an execution", changeMapping("normalized", () => ({ execution: undefined })), "lacks executable mapping identity"],
    ["a normalized mapping that derives", changeMapping("normalized", (mapping) => ({ execution: { ...mapping.execution, kind: "derivation" } })), "has incompatible execution contract"],
    ["a derived mapping that converts", changeMapping("derived", (mapping) => ({ execution: { ...mapping.execution, kind: "conversion" } })), "has incompatible execution contract"],
    ["a simplified mapping without limitations", changeMapping("simplified", () => ({ limitations: [] })), "has incompatible execution contract"],
    ["an unknown packet field", changeMapping("derived", readsOnly("TelemetryPacket.NoSuchField")), "references missing packet input TelemetryPacket.NoSuchField"],
    ["an unknown iRacing variable", changeMapping("derived", readsOnly("iRacing.NoSuchVariable"), ["iracing"]), "references missing source input iRacing.NoSuchVariable"],
    ["an unknown game extension field", changeMapping("derived", readsOnly("acc.noSuchField"), ["acc"]), "references missing source input acc.noSuchField"],
    ["a read of the whole parser state", changeMapping("direct", () => ({ sources: ["RaceIQ.ParserState.anything"] })), "still uses broad parser-state fallback"],
  ])("rejects %s", (_problem, { catalog, subject }, message) => {
    expect(() => assertTelemetryCatalogComplete(catalog)).toThrow(`${subject} ${message}`);
  });

  test("accepts session info that RaceIQ computes itself", () => {
    const { catalog } = changeMapping("derived", readsOnly("iRacing.SessionInfo.computedValue"), ["iracing"]);
    expect(() => assertTelemetryCatalogComplete(catalog)).not.toThrow();
  });

  test("rejects a source count that differs from the inventory", () => {
    const catalog = changeCatalog({ sources: { ...TELEMETRY_CATALOG.sources, acc: TELEMETRY_CATALOG.sources.acc.slice(1) } });
    expect(() => assertTelemetryCatalogComplete(catalog)).toThrow(/^acc /);
  });
});

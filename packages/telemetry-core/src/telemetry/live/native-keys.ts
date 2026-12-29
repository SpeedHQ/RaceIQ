import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { RACE_ENGINEER_CALLOUT_SEMANTIC_IDS } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import { getBuiltinTelemetryDerivation } from "../derivations/builtins";
import { sources } from "../resolver/value";
import { liveSemanticIds } from "./semantics";

const cache = new Map<GameId, ReadonlySet<string>>();

/**
 * Keys of `nativeValues` the live frames for `gameId` can read: the catalog
 * sources of every live and Race Engineer semantic id (and derivation inputs), minus the leading
 * source-namespace segment (`iRacing.LFshockDefl` -> `LFshockDefl`).
 */
export function liveNativeKeys(gameId: GameId): ReadonlySet<string> {
  const cached = cache.get(gameId);
  if (cached) return cached;
  const variables = new Map<string, TelemetryVariableDefinition>(TELEMETRY_CATALOG.variables.map((variable) => [variable.id, variable]));
  const keys = new Set<string>();
  const seen = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const mapping = variables.get(id)?.games[gameId];
    if (!mapping || mapping.kind === "unavailable") return;
    for (const source of sources(mapping)) {
      const dot = source.indexOf(".");
      if (dot >= 0) keys.add(source.slice(dot + 1));
    }
    if (mapping.kind === "derived") {
      for (const input of getBuiltinTelemetryDerivation(id)?.inputs ?? []) visit(input.semanticId);
    }
  };
  for (const id of liveSemanticIds(gameId)) visit(id);
  for (const id of RACE_ENGINEER_CALLOUT_SEMANTIC_IDS) visit(id);
  cache.set(gameId, keys);
  return keys;
}

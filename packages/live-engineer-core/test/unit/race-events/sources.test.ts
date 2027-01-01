import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { liveEngineerRequiredSemanticIds, liveRadarSemanticIds, liveSemanticIds } from "@raceiq/telemetry-core/telemetry/live/semantics";
import { RACE_ENGINEER_CALLOUT_SEMANTIC_IDS } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import { GapTrendTracker } from "../../../src/gap-trend";
import { ProximityRadar } from "../../../src/proximity-radar";
import { isSemanticMappedForGame } from "@raceiq/shared/telemetry/catalog/query";
import { SOURCE_IDS } from "../../../src/race-events/sources";
import { GAME_CALLOUTS } from "../../../src/race-events/games";
import type { AnyHandler } from "../../../src/race-events/types";

const frameWith = (game: GameId, ids: readonly string[]): LiveResolvedSemanticFrame => ({
  simulator: game, sessionId: 1, streamId: "s", sequence: 0,
  observedAt: { domain: "wall-clock", milliseconds: 0 }, ids,
  values: ids.map((semanticId) => ({
    semanticId, value: 0, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
    confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
    provenance: {}, schemaVersion: "test", limitations: [],
  }) as unknown as ResolvedValue<unknown>),
}) as LiveResolvedSemanticFrame;

const detectedSource = (game: GameId, ids: readonly string[]): string => {
  const tracker = new GapTrendTracker();
  tracker.feed(frameWith(game, ids), 0);
  return (tracker as unknown as { source: string }).source;
};

const SOURCE_BY_GAME: Partial<Record<GameId, string>> = {
  "f1-2025": "gap-to-ahead", acc: "neighbour-ms", "ac-evo": "ac-evo-derived", iracing: "relative-gap", lmu: "lmu-native",
  // Its gaps come from the board on the screen.
  "fm-2023": "none",
};
const RADAR_GAMES: readonly GameId[] = ["acc", "f1-2025", "ac-evo", "iracing", "lmu"];

describe("SOURCE_IDS", () => {
  for (const game of KNOWN_GAME_IDS) {
    const gap = SOURCE_IDS["gap-trend"][game];
    test(`${game} gap-trend: GapTrendTracker ${gap ? "detects a source from exactly these ids" : "detects none"}`, () => {
      expect(detectedSource(game, gap ?? [])).toBe(gap ? SOURCE_BY_GAME[game]! : "none");
      expect(detectedSource(game, [])).toBe("none");
    });

    const radar = SOURCE_IDS.radar[game];
    test(`${game} radar ids equal liveRadarSemanticIds restricted to catalog-available ids`, () => {
      const expected: string[] = liveRadarSemanticIds(game).filter((id) => isSemanticMappedForGame(id, game));
      expect([...(radar ?? [])] as string[]).toEqual(expected as string[]);
    });
    test(`${game} radar: ProximityRadar ${RADAR_GAMES.includes(game) ? "answers with a radar" : "returns no radar"}`, () => {
      const result = new ProximityRadar().feed(frameWith(game, radar ?? []), 0);
      expect(result.radar !== null).toBe(RADAR_GAMES.includes(game));
    });
  }
});

describe("projector id coverage", () => {
  for (const game of KNOWN_GAME_IDS) {
    test(`${game}: every handler id and every source id is projected`, () => {
      const projected = new Set<string>([
        ...liveSemanticIds(game), ...liveEngineerRequiredSemanticIds(game), ...RACE_ENGINEER_CALLOUT_SEMANTIC_IDS, ...liveRadarSemanticIds(game),
      ]);
      const needed = new Map<string, Set<string>>();
      const need = (id: string, owner: string) => needed.set(id, (needed.get(id) ?? new Set<string>()).add(owner));
      for (const [event, cell] of Object.entries(GAME_CALLOUTS[game] as Record<string, { status: string; handler?: AnyHandler }>)) {
        if (cell.status !== "supported" && cell.status !== "no-data") continue;
        const handler = cell.handler;
        if (handler?.kind !== "frame") continue;
        for (const id of [...handler.requires, ...handler.readiness, ...handler.optional] as string[]) need(id, event);
      }
      for (const [source, byGame] of Object.entries(SOURCE_IDS)) {
        for (const id of (byGame as Record<GameId, readonly string[] | null>)[game] ?? []) need(id, `source:${source}`);
      }
      const missing = [...needed].filter(([id]) => !projected.has(id)).map(([id, owners]) => `${id} (${[...owners].sort().join(", ")})`).sort();
      expect(missing, `${game} ids not projected`).toEqual([]);
    });
  }
});

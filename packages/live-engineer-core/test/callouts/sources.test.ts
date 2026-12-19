import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { liveRadarSemanticIds } from "@raceiq/telemetry-core/telemetry/live/semantics";
import { GapTrendTracker } from "../../src/gap-trend";
import { ProximityRadar } from "../../src/proximity-radar";
import { isSemanticMappedForGame } from "@raceiq/shared/telemetry/catalog/query";
import { SOURCE_IDS } from "../../src/callouts/sources";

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
};
const RADAR_GAMES: readonly GameId[] = ["acc", "f1-2025", "ac-evo", "iracing"];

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

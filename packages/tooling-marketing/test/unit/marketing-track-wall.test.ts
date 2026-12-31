import { expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { fmTrackCatalog } from "@raceiq/game-fm-2023-metadata/racing/tracks/catalogs/fm";
import { getF1Tracks } from "@raceiq/game-f1-2025-metadata/racing/tracks/catalogs/f1";
import { getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllIRacingTracks } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { buildMarketingTrackWallFixture } from "@raceiq/tooling-marketing/marketing/track-wall-data";

const fixture = buildMarketingTrackWallFixture();
const countsByGame = {
  "fm-2023": fmTrackCatalog.size,
  "f1-2025": getF1Tracks().size,
  acc: getAccTracks().size,
  "ac-evo": getAcEvoTracks().size,
  iracing: getAllIRacingTracks().length,
  ams2: 0,
  lmu: 0,
  raceroom: 0,
  gt7: 0,
} satisfies Record<GameId, number>;
const expectedCounts = KNOWN_GAME_IDS.map((gameId) => countsByGame[gameId]);


test("matches authoritative catalog membership and counts", () => {
  expect(fixture.games.map((game) => game.gameId)).toEqual([...KNOWN_GAME_IDS]);
  expect(fixture.games.map((game) => game.count)).toEqual(expectedCounts);
  expect(fixture.tracks).toHaveLength(expectedCounts.reduce((sum, count) => sum + count, 0));
});

test("is byte-equivalent and uses the declared synthetic count formula", () => {
  expect(JSON.stringify(buildMarketingTrackWallFixture())).toBe(JSON.stringify(fixture));
  for (const track of fixture.tracks) {
    expect(track.lapCount).toBeGreaterThanOrEqual(3);
    expect(track.lapCount).toBeLessThanOrEqual(148);
    expect(track.setupCount).toBeGreaterThanOrEqual(0);
    expect(track.setupCount).toBeLessThanOrEqual(12);
    expect(track.mapKind === "none").toBe(track.mapSrc === null);
  }
});

test("weaves every normalized catalog row exactly once", () => {
  const keys = fixture.tracks.map((track) => track.key);
  expect(new Set(keys).size).toBe(keys.length);
  for (const gameId of KNOWN_GAME_IDS) {
    expect(keys.filter((key) => key.startsWith(`${gameId}:`))).toHaveLength(fixture.games.find((game) => game.gameId === gameId)?.count ?? 0);
  }
});

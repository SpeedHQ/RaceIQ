import { getGame, registerGame, tryGetGame } from "@raceiq/shared/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import { setAMS2Catalog } from "@raceiq/game-ams2-metadata/index";
import { setGT7Catalog } from "@raceiq/game-gt7-metadata/index";
import { setLMUCatalog, type LMUCarCatalogEntry, type LMUTrackCatalogEntry } from "@raceiq/game-lmu-metadata/catalog";
import { setRaceRoomNames, type RaceRoomNames } from "@raceiq/game-raceroom-metadata/index";

interface NamedRow {
  id: string;
  name: string;
}

type AMS2Rows = Parameters<typeof setAMS2Catalog>;

type GameDataRows =
  | { gameId: "lmu"; cars: Omit<LMUCarCatalogEntry, "thumbnail">[]; tracks: Omit<LMUTrackCatalogEntry, "boundariesSvg">[] }
  | { gameId: "ams2"; cars: AMS2Rows[0]; tracks: AMS2Rows[1] }
  | ({ gameId: "raceroom" } & RaceRoomNames)
  | { gameId: Exclude<GameId, "lmu" | "ams2" | "raceroom">; cars: NamedRow[]; tracks: NamedRow[] };

/** What `GET /api/game-data/<gameId>` answers. `contentVersion` is null for the data built into RaceIQ. */
export type GameData = GameDataRows & { contentVersion: string | null };

function preferNames(gameId: GameId, cars: readonly NamedRow[], tracks: readonly NamedRow[]): void {
  const carNames = new Map(cars.map(({ id, name }) => [id, name]));
  const trackNames = new Map(tracks.map(({ id, name }) => [id, name]));
  const adapter = getGame(gameId);
  registerGame({
    ...adapter,
    getCarName: (id) => carNames.get(id) ?? adapter.getCarName(id),
    getTrackName: (id) => trackNames.get(id) ?? adapter.getTrackName(id),
  });
}

/** Uses the server's cars and tracks in this web app instead of the bundled ones. Call once per game. */
export function applyGameData(data: GameData): void {
  if (!tryGetGame(data.gameId)) return;
  switch (data.gameId) {
    case "lmu":
      return setLMUCatalog(
        data.cars.map((car) => ({ ...car, thumbnail: null })),
        data.tracks.map((track) => ({ ...track, boundariesSvg: "" })),
      );
    case "ams2":
      return setAMS2Catalog(data.cars, data.tracks);
    case "raceroom":
      return setRaceRoomNames(data);
    case "gt7":
      return setGT7Catalog(data.cars, data.tracks);
    default:
      return preferNames(data.gameId, data.cars, data.tracks);
  }
}

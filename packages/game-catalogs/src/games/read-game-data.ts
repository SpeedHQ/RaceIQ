import type { GameData } from "./game-data";
import { loadKunosCarCatalog } from "@raceiq/shared/racing/cars/kunos-catalog";
import { activeCatalogVersion } from "@raceiq/shared/platform/runtime/game-catalog";
import type { GameId } from "@raceiq/shared/games/ids";
import { getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { getAllAccCars } from "@raceiq/game-acc-metadata/racing/cars/acc";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { getAcEvoLegacyOrdinalTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { ams2CarCatalog, ams2TrackCatalog } from "@raceiq/game-ams2-metadata/index";
import { getAllF1Cars } from "@raceiq/game-f1-2025-metadata/racing/cars/f1";
import { getF1TrackName, getF1Tracks } from "@raceiq/game-f1-2025-metadata/racing/tracks/catalogs/f1";
import { fmCarCatalog, getFmCarName } from "@raceiq/game-fm-2023-metadata/racing/cars/fm";
import { fmTrackCatalog, getFmTrackName } from "@raceiq/game-fm-2023-metadata/racing/tracks/catalogs/fm";
import { gt7Cars } from "@raceiq/game-gt7-metadata/index";
import { gt7Tracks } from "@raceiq/game-gt7-metadata/tracks";
import { getAllIRacingCars } from "@raceiq/game-iracing-metadata/racing/cars/iracing";
import { getAllIRacingTracks, getIRacingTrackName } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { lmuCarCatalog, lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { raceRoomNames } from "@raceiq/game-raceroom-metadata/index";

function named(ids: Iterable<number>, name: (id: number) => string): { id: string; name: string }[] {
  return Array.from(ids, (id) => ({ id: String(id), name: name(id) }));
}

/** Catalog rows only: names a driver's own sessions added stay on the server, because overlays read this signed out. */
export function readGameData(gameId: GameId): GameData {
  const contentVersion = activeCatalogVersion(gameId);
  switch (gameId) {
    case "fm-2023":
      return { gameId, contentVersion, cars: named(fmCarCatalog.keys(), getFmCarName), tracks: named(fmTrackCatalog.keys(), getFmTrackName) };
    case "f1-2025":
      return { gameId, contentVersion, cars: getAllF1Cars(), tracks: named(getF1Tracks().keys(), getF1TrackName) };
    case "acc":
      return {
        gameId, contentVersion,
        cars: getAllAccCars().map(({ id, name }) => ({ id: String(id), name })),
        tracks: Array.from(getAccTracks().values(), ({ id, name, variant }) => ({ id: String(id), name: `${name} - ${variant}` })),
      };
    case "ac-evo":
      return {
        gameId, contentVersion,
        cars: Array.from(loadKunosCarCatalog("ac-evo").byId.values(), ({ name }) => ({ id: name.trim(), name: name.trim() })),
        tracks: Array.from(getAcEvoLegacyOrdinalTracks().values(), ({ name, variant }) => ({ id: acEvoTrackId(name, variant), name: `${name} - ${variant}` })),
      };
    case "iracing":
      return {
        gameId, contentVersion,
        cars: getAllIRacingCars().map(({ ordinal, name }) => ({ id: String(ordinal), name })),
        tracks: getAllIRacingTracks().map(({ ordinal }) => ({ id: String(ordinal), name: getIRacingTrackName(ordinal) })),
      };
    case "lmu":
      return {
        gameId, contentVersion,
        cars: lmuCarCatalog.map(({ thumbnail: _thumbnail, ...car }) => car),
        tracks: lmuTrackCatalog.map(({ boundariesSvg: _boundariesSvg, ...track }) => track),
      };
    case "ams2":
      return { gameId, contentVersion, cars: ams2CarCatalog, tracks: ams2TrackCatalog };
    case "gt7":
      return { gameId, contentVersion, cars: gt7Cars(), tracks: gt7Tracks() };
    case "raceroom":
      return { gameId, contentVersion, ...raceRoomNames() };
  }
}

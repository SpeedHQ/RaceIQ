import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getAllGames } from "@raceiq/shared/games/registry";

// Playwright runs on Node, which cannot load the JSON imports of the game catalogs.
initGameAdapters();
console.log(JSON.stringify(getAllGames().map(({ displayName, routePrefix }) => ({ displayName, routePrefix }))));

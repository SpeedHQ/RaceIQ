import type { GameId } from "@raceiq/shared/games/ids";
import { SETUP_CATALOG, type SetupCatalogSourceVariable } from "./data";

export function getSetupCatalogSources(
  gameId: GameId,
): readonly SetupCatalogSourceVariable[] {
  return SETUP_CATALOG.sources[gameId] ?? [];
}

import { createAssetPackService } from "@raceiq/backend-core/runtime/asset-packs/service";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { requeueCapturesWithoutPack } from "@raceiq/backend-core/session-capture/missing-pack-length";
import { areGamesChosen, loadSettings } from "@raceiq/runtime-config/settings";
import { getAllGames } from "@raceiq/shared/games/registry";
import { assetPackManifest } from "@raceiq/shared/platform/runtime/asset-packs";
import { ASSET_PACKS_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { invalidateTrackSegments } from "@raceiq/shared/racing/tracks/storage/meta";

export const assetPacks = createAssetPackService({
  manifest: assetPackManifest(),
  root: ASSET_PACKS_DIR,
  baseUrl: process.env.RACEIQ_ASSET_PACK_BASE_URL,
  games: () => getAllGames().map((game) => game.id),
  settings() {
    const settings = loadSettings({ syncLaunchOnLogin: false });
    return { hiddenGames: settings.hiddenGames, gamesChosen: areGamesChosen(settings) };
  },
  broadcast: (message) => wsManager.broadcastNotification({ ...message }),
  onInstalled(gameId) {
    invalidateTrackSegments();
    requeueCapturesWithoutPack(gameId).catch((error) => console.error(`[Asset packs] Sessions of ${gameId} were not requeued:`, error));
  },
});

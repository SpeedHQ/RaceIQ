import { client } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { isGamePackReady } from "@raceiq/shared/platform/runtime/asset-packs";

/** Ends the capture revision of facts whose track length is unknown only because the game's track files are not installed yet. */
const NO_PACK = ":no-pack";

export function captureRevisionWithPackState(revision: string, gameId: GameId, trackLengthMeters: number | null): string {
  return trackLengthMeters === null && !isGamePackReady(gameId) ? `${revision}${NO_PACK}` : revision;
}

/** Makes the dashboard processor read the captures again that were summarised without the game's track files. */
export async function requeueCapturesWithoutPack(gameId: GameId, signal?: AbortSignal): Promise<void> {
  await withDatabaseWrite(() => client.execute({
    sql: `UPDATE dashboard_summary_state SET source_revision=source_revision+1,capture_dirty=1,capture_ready=1,next_retry_at=NULL,updated_at=datetime('now')
      WHERE capture_dirty=0 AND deleted=0 AND session_id IN (
        SELECT p.session_id FROM dashboard_session_summaries p JOIN sessions s ON s.id=p.session_id
        WHERE p.game_id=? AND p.capture_revision LIKE ? AND s.raw_file IS NOT NULL)`,
    args: [gameId, `%${NO_PACK}`],
  }), signal);
}

/** Covers a process that stopped between installing a pack and requeueing its captures. */
export async function requeueCapturesOfInstalledPacks(signal?: AbortSignal): Promise<void> {
  for (const gameId of KNOWN_GAME_IDS) {
    if (isGamePackReady(gameId)) await requeueCapturesWithoutPack(gameId, signal);
  }
}

/** Another thread can install the pack while facts are read, before they are there for it to requeue. */
export async function requeueIfPackArrived(captureRevision: string, gameId: GameId, signal?: AbortSignal): Promise<void> {
  if (captureRevision.endsWith(NO_PACK) && isGamePackReady(gameId)) await requeueCapturesWithoutPack(gameId, signal);
}

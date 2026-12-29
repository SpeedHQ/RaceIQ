import { useGamePack } from "@raceiq/client-platform/hooks/game-packs";
import { m } from "@raceiq/client-platform/messages";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { Button } from "@raceiq/client-ui/button";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";

/** Explains missing maps and car images while the game's files are not installed; renders nothing otherwise. */
export function GamePackNotice({ gameId, className = "" }: { gameId: GameId | null; className?: string }) {
  const pack = useGamePack(gameId);
  if (!pack || pack.state === "ready" || pack.usingOlderVersion) return null;
  const game = getGame(pack.gameId).displayName;
  return (
    <div role="status" className={`flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-app-border bg-app-surface px-4 py-3 text-sm text-app-text ${className}`}>
      <p>{pack.state === "failed" ? m.game_pack_notice_failed({ game }) : m.game_pack_notice_downloading({ game })}</p>
      {pack.state === "failed" && <Button type="button" variant="outline" size="sm" onClick={() => uiStore.actions.openSettings("updates")}>{m.game_pack_notice_link()}</Button>}
    </div>
  );
}

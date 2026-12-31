import { useGamePack } from "@raceiq/client-platform/hooks/game-packs";
import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { Link } from "@tanstack/react-router";

/** Explains missing maps and car images while the game's files are not installed; renders nothing otherwise. */
export function GamePackNotice({ gameId, className = "" }: { gameId: GameId | null; className?: string }) {
  const pack = useGamePack(gameId);
  if (!pack || pack.state === "ready" || pack.usingOlderVersion) return null;
  const game = getGame(pack.gameId).displayName;
  return (
    <div role="status" className={`flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-app-card bg-app-card px-5 py-3 text-sm text-app-text ${className}`}>
      <p>{pack.state === "failed" ? m.game_pack_notice_failed({ game }) : m.game_pack_notice_downloading({ game })}</p>
      {pack.state === "failed" && (
        <Link
          to="/settings/$section"
          params={{ section: "updates" }}
          className="inline-flex h-9 items-center rounded-full bg-app-selected px-4 font-medium transition-colors hover:bg-app-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent pointer-coarse:h-11"
        >
          {m.game_pack_notice_link()}
        </Link>
      )}
    </div>
  );
}

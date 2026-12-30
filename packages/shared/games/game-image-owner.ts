import type { GameId } from "./ids";

/** Games with pictures in `images/`: cars, tracks seen from above, or both. */
export const GAME_IMAGE_GAMES = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"] as const satisfies readonly GameId[];

/** Browser address of a game's `images/` folder. */
export function gameImagesPath(gameId: GameId): string {
  return `/game-images/${gameId}/`;
}

/** The game whose files a static image URL path belongs to, or null for any other path. */
export function gameImageOwner(pathname: string): (typeof GAME_IMAGE_GAMES)[number] | null {
  return GAME_IMAGE_GAMES.find((gameId) => pathname.startsWith(gameImagesPath(gameId))) ?? null;
}

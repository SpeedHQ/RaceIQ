import type { GameId } from "./ids";

/** Games that keep browser images below `assets/public`. */
export const GAME_IMAGE_GAMES = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu"] as const satisfies readonly GameId[];

/** Longer prefixes come first: Forza Motorsport owns every `/car-images/` path that no other game claims. */
const OWNER_BY_PREFIX: readonly [prefix: string, owner: (typeof GAME_IMAGE_GAMES)[number]][] = [
  ...GAME_IMAGE_GAMES.map((gameId) => [`/track-birds-eye/${gameId}/`, gameId] as [string, typeof gameId]),
  ["/car-images/f1/", "f1-2025"],
  ["/car-images/ac-evo-", "ac-evo"],
  ["/car-images/acc-", "acc"],
  ["/car-images/", "fm-2023"],
  ["/iracing-car-images/", "iracing"],
];

/** The game whose files a static image URL path belongs to, or null for any other path. */
export function gameImageOwner(pathname: string): (typeof GAME_IMAGE_GAMES)[number] | null {
  return OWNER_BY_PREFIX.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? null;
}

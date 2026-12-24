import type { GameId } from "../games/ids";

export const FLAG_SECTOR_SCOPES = ["all", "current-and-next", "current"] as const;
export type FlagSectorScope = (typeof FLAG_SECTOR_SCOPES)[number];

export const FLAG_CALLOUT_MODES = [...FLAG_SECTOR_SCOPES, "off"] as const;
export type FlagCalloutMode = (typeof FLAG_CALLOUT_MODES)[number];

export const FLAG_CALLOUT_GAMES: ReadonlySet<GameId> = new Set<GameId>(["f1-2025", "acc", "ac-evo", "iracing", "lmu"]);
/** Games that report yellow flags per sector, so the driver can pick which ones to hear. */
export const FLAG_SECTOR_GAMES: ReadonlySet<GameId> = new Set<GameId>(["lmu"]);

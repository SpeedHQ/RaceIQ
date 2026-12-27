import type { GameId } from "@raceiq/shared/games/ids";
import { isRecord, type OverlayLayoutV1 } from "./layout";
import { OVERLAY_STARTER_KINDS, type OverlayStarterKind } from "./overlay-starter-presets";

export type OverlayStarterSelection = `starter:${OverlayStarterKind}`;

/** A starter supplied by RaceIQ, or the id of one of the game's saved layouts. */
export type OverlayLayoutSelection = string;

/** Active for every game until the driver picks another layout. */
export const DEFAULT_OVERLAY_SELECTION: OverlayStarterSelection = "starter:race";

/** Saved layouts carried over from the single layout RaceIQ kept before layouts were per game. */
const CARRIED_OVER_PREFIX = "carried-over:";

export interface ActiveOverlayLayout {
  gameId: GameId;
  selection: OverlayLayoutSelection;
  layout: OverlayLayoutV1;
}

/** What the on-screen overlay draws; every field is null until RaceIQ has seen a game. */
export type DisplayedOverlayLayout = ActiveOverlayLayout | { gameId: null; selection: null; layout: null };

export function starterSelection(kind: OverlayStarterKind): OverlayStarterSelection {
  return `starter:${kind}`;
}

export function starterKindOf(selection: OverlayLayoutSelection): OverlayStarterKind | null {
  return OVERLAY_STARTER_KINDS.find((kind) => starterSelection(kind) === selection) ?? null;
}

export function carriedOverLayoutId(gameId: string): string {
  return `${CARRIED_OVER_PREFIX}${gameId}`;
}

export function isCarriedOverLayout(id: string): boolean {
  return id.startsWith(CARRIED_OVER_PREFIX);
}

/** Write path: the request body of `PUT /api/overlays/active-layout`. */
export function parseOverlaySelectionInput(value: unknown): OverlayLayoutSelection | null {
  return isRecord(value) && typeof value.selection === "string" && value.selection !== "" ? value.selection : null;
}

/** Read path for the stored map: drops unusable entries, never throws. */
export function parseOverlaySelectionsLenient(value: unknown): Record<string, OverlayLayoutSelection> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
}

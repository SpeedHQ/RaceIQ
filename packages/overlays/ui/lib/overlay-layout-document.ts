import type { GameId } from "@raceiq/shared/games/ids";
import type { OverlayLayoutSelection } from "../../contracts/active-layout";
import type { OverlayLayoutV1 } from "../../contracts/layout";
import { OVERLAY_PRESET_NAME_MAX_LENGTH, overlayPresetNamesEqual, type OverlayPresetV1 } from "../../contracts/presets";

/** One layout of one game, as shown in an editor. Edits always save back to this game and selection. */
export interface OverlayLayoutDocument {
  gameId: GameId;
  selection: OverlayLayoutSelection;
  /** Name it is stored under, or the starter's label; null while a saved layout's name is not loaded. */
  name: string | null;
  /** True when this is the game's active layout. */
  active: boolean;
  layout: OverlayLayoutV1;
}

export function isSameDocument(a: Pick<OverlayLayoutDocument, "gameId" | "selection">, b: Pick<OverlayLayoutDocument, "gameId" | "selection">): boolean {
  return a.gameId === b.gameId && a.selection === b.selection;
}

/** `name`, or `name 2`, `name 3`, … when a saved layout already uses it. */
export function availableLayoutName(name: string, presets: readonly OverlayPresetV1[]): string {
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? "" : ` ${number}`;
    const candidate = `${name.slice(0, OVERLAY_PRESET_NAME_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
    if (!presets.some((preset) => overlayPresetNamesEqual(preset.name, candidate))) return candidate;
  }
}

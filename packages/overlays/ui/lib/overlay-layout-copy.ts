import { tryGetGame } from "@raceiq/shared/games/registry";
import { isCarriedOverLayout, starterKindOf, type OverlayLayoutSelection } from "../../contracts/active-layout";
import type { OverlayStarterKind } from "../../contracts/overlay-starter-presets";
import { MAX_OVERLAY_PRESETS_PER_GAME, type OverlayPresetV1 } from "../../contracts/presets";
import { m } from "@raceiq/client-platform/messages";

export function overlayGameName(gameId: string): string {
  return tryGetGame(gameId)?.displayName ?? gameId;
}

export function starterLabel(kind: OverlayStarterKind): string {
  return kind === "race" ? m.overlays_presets_starter_race() : m.overlays_presets_starter_practice();
}

export function documentName(selection: OverlayLayoutSelection, presets: readonly OverlayPresetV1[]): string | null {
  const kind = starterKindOf(selection);
  return kind ? starterLabel(kind) : presets.find((preset) => preset.id === selection)?.name ?? null;
}

/** Carried-over layouts are stored in English as `My layout`, `My layout 2`, …; only their label is translated. */
export function layoutLabel(selection: OverlayLayoutSelection, name: string | null): string {
  if (!isCarriedOverLayout(selection)) return name ?? "…";
  const number = / \d+$/.exec(name ?? "")?.[0] ?? "";
  return `${m.overlays_presets_carried_over()}${number}`;
}

export function layoutFailureMessage(error: unknown, fallback: string): string {
  const code = error instanceof Error ? error.message : "";
  if (code === "duplicate-name") return m.overlays_presets_error_duplicate();
  if (code === "preset-limit") return m.overlays_presets_error_limit({ max: MAX_OVERLAY_PRESETS_PER_GAME });
  return fallback;
}

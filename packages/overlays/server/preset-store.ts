import { saveSettings, type AppSettings } from "@raceiq/runtime-config/settings";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import type { GameId } from "@raceiq/shared/games/ids";
import { parseOverlaySelectionsLenient } from "../contracts/active-layout";
import {
  MAX_OVERLAY_PRESETS_PER_GAME,
  compareOverlayPresets,
  overlayPresetNamesEqual,
  parseOverlayPresetsLenient,
  type OverlayPresetInput,
  type OverlayPresetV1,
} from "../contracts/presets";
import { announceActiveOverlayLayoutChange } from "./layout-store";
import { loadOverlaySettings } from "./overlay-settings";

type UpsertOverlayPresetResult =
  | { ok: true; preset: OverlayPresetV1 }
  | { ok: false; error: "not-found" | "duplicate-name" | "preset-limit" };

function persist(settings: AppSettings): void {
  saveSettings(settings);
  wsManager.broadcastNotification({ type: "overlay-presets-updated" });
}

export function listOverlayPresets(gameId: GameId): OverlayPresetV1[] {
  return parseOverlayPresetsLenient(loadOverlaySettings().overlayPresets)
    .filter((preset) => preset.gameId === gameId)
    .sort(compareOverlayPresets);
}

export function upsertOverlayPreset(gameId: GameId, id: string, input: OverlayPresetInput): UpsertOverlayPresetResult {
  const settings = loadOverlaySettings();
  const all = parseOverlayPresetsLenient(settings.overlayPresets);
  const existing = all.find((preset) => preset.id === id);
  if (existing && existing.gameId !== gameId) return { ok: false, error: "not-found" };
  const sameGame = all.filter((preset) => preset.gameId === gameId);
  if (sameGame.some((preset) => preset.id !== id && overlayPresetNamesEqual(preset.name, input.name))) {
    return { ok: false, error: "duplicate-name" };
  }
  if (!existing && sameGame.length >= MAX_OVERLAY_PRESETS_PER_GAME) return { ok: false, error: "preset-limit" };
  const preset: OverlayPresetV1 = { id, gameId, name: input.name, layout: input.layout, updatedAt: new Date().toISOString() };
  persist({ ...settings, overlayPresets: existing ? all.map((entry) => (entry.id === id ? preset : entry)) : [...all, preset] });
  if (parseOverlaySelectionsLenient(settings.overlayActiveLayouts)[gameId] === id) announceActiveOverlayLayoutChange();
  return { ok: true, preset };
}

export function deleteOverlayPreset(gameId: GameId, id: string): boolean {
  const settings = loadOverlaySettings();
  const all = parseOverlayPresetsLenient(settings.overlayPresets);
  if (!all.some((preset) => preset.id === id && preset.gameId === gameId)) return false;
  const overlayPresets = all.filter((preset) => preset.id !== id);
  const { [gameId]: active, ...otherSelections } = parseOverlaySelectionsLenient(settings.overlayActiveLayouts);
  if (active === id) {
    persist({ ...settings, overlayPresets, overlayActiveLayouts: otherSelections });
    announceActiveOverlayLayoutChange();
  } else {
    persist({ ...settings, overlayPresets });
  }
  return true;
}

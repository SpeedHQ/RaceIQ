import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import {
  MAX_OVERLAY_PRESETS_PER_GAME,
  compareOverlayPresets,
  overlayPresetNamesEqual,
  parseOverlayPresetsLenient,
  type OverlayPresetInput,
  type OverlayPresetV1,
} from "@raceiq/shared/overlays/presets";

export type UpsertOverlayPresetResult =
  | { ok: true; preset: OverlayPresetV1 }
  | { ok: false; error: "not-found" | "duplicate-name" | "preset-limit" };

function readAll(): OverlayPresetV1[] {
  return parseOverlayPresetsLenient(loadSettings({ syncLaunchOnLogin: false }).overlayPresets);
}

function persist(presets: OverlayPresetV1[]): void {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  saveSettings({ ...settings, overlayPresets: presets });
  wsManager.broadcastNotification({ type: "overlay-presets-updated" });
}

export function listOverlayPresets(gameId: string): OverlayPresetV1[] {
  return readAll()
    .filter((preset) => preset.gameId === gameId)
    .sort(compareOverlayPresets);
}

export function upsertOverlayPreset(gameId: string, id: string, input: OverlayPresetInput): UpsertOverlayPresetResult {
  const all = readAll();
  const existing = all.find((preset) => preset.id === id);
  if (existing && existing.gameId !== gameId) return { ok: false, error: "not-found" };
  const sameGame = all.filter((preset) => preset.gameId === gameId);
  if (sameGame.some((preset) => preset.id !== id && overlayPresetNamesEqual(preset.name, input.name))) {
    return { ok: false, error: "duplicate-name" };
  }
  if (!existing && sameGame.length >= MAX_OVERLAY_PRESETS_PER_GAME) return { ok: false, error: "preset-limit" };
  const preset: OverlayPresetV1 = { id, gameId, name: input.name, layout: input.layout, updatedAt: new Date().toISOString() };
  persist(existing ? all.map((entry) => (entry.id === id ? preset : entry)) : [...all, preset]);
  return { ok: true, preset };
}

export function deleteOverlayPreset(gameId: string, id: string): boolean {
  const all = readAll();
  if (!all.some((preset) => preset.id === id && preset.gameId === gameId)) return false;
  persist(all.filter((preset) => preset.id !== id));
  return true;
}

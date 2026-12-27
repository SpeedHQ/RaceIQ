import { didSettingsLoadFail, loadSettings, saveSettings, type AppSettings } from "@raceiq/runtime-config/settings";
import { getAllGames } from "@raceiq/shared/games/registry";
import { carriedOverLayoutId } from "../contracts/active-layout";
import { parseOverlayLayoutLenient } from "../contracts/layout";
import { overlayPresetNamesEqual, parseOverlayPresetsLenient, type OverlayPresetV1 } from "../contracts/presets";

const CARRIED_OVER_NAME = "My layout";

function availableName(presets: readonly OverlayPresetV1[]): string {
  let name = CARRIED_OVER_NAME;
  for (let number = 2; presets.some((preset) => overlayPresetNamesEqual(preset.name, name)); number++) {
    name = `${CARRIED_OVER_NAME} ${number}`;
  }
  return name;
}

function carryOver(settings: AppSettings): AppSettings {
  const layout = parseOverlayLayoutLenient(settings.overlayLayout);
  if (layout.placements.length === 0) return { ...settings, overlayActiveLayouts: {} };
  const presets = parseOverlayPresetsLenient(settings.overlayPresets);
  const updatedAt = new Date().toISOString();
  const created: OverlayPresetV1[] = [];
  const selections: Record<string, string> = {};
  for (const { id: gameId } of getAllGames()) {
    const id = carriedOverLayoutId(gameId);
    selections[gameId] = id;
    // An older RaceIQ version drops the selections but keeps the layouts an earlier carry-over saved.
    if (presets.some((preset) => preset.id === id)) continue;
    created.push({ id, gameId, name: availableName(presets.filter((preset) => preset.gameId === gameId)), layout, updatedAt });
  }
  const stored: unknown[] = Array.isArray(settings.overlayPresets) ? settings.overlayPresets : [];
  return { ...settings, overlayActiveLayouts: selections, overlayPresets: [...stored, ...created] };
}

/** Every read of selections or saved layouts goes through here, so none can miss the one-time carry-over. */
export function loadOverlaySettings(): AppSettings {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  // Saving after a failed load would replace the driver's settings file with defaults.
  if (settings.overlayActiveLayouts !== null || didSettingsLoadFail()) return settings;
  const carriedOver = carryOver(settings);
  try {
    saveSettings(carriedOver);
  } catch (error) {
    // Carried-over ids are fixed per game, so the next read can safely try again.
    console.error("[Overlays] Could not save the carried-over layout:", error);
  }
  return carriedOver;
}

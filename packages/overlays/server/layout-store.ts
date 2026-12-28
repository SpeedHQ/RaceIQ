import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { didSettingsLoadFail, loadSettings, saveSettings, subscribeSettingsSaved, type AppSettings } from "@raceiq/runtime-config/settings";
import type { GameId } from "@raceiq/shared/games/ids";
import {
  DEFAULT_OVERLAY_SELECTION,
  parseOverlaySelectionsLenient,
  starterKindOf,
  starterSelection,
  type ActiveOverlayLayout,
  type OverlayLayoutSelection,
} from "../contracts/active-layout";
import type { OverlayHostMonitor } from "../contracts/layout";
import { starterPresetLayout, type OverlayScreenSize, type OverlayStarterKind } from "../contracts/overlay-starter-presets";
import { parseOverlayPresetsLenient, type OverlayPresetV1 } from "../contracts/presets";
import { loadOverlaySettings } from "./overlay-settings";

const SCREEN_WITHOUT_HOST: OverlayScreenSize = { width: 1920, height: 1080 };

const listeners = new Set<() => void>();

export function onActiveOverlayLayoutChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function announceActiveOverlayLayoutChange(): void {
  wsManager.broadcastNotification({ type: "overlay-layout-updated" });
  for (const listener of [...listeners]) listener();
}

function findPreset(settings: AppSettings, gameId: GameId, id: string): OverlayPresetV1 | undefined {
  return parseOverlayPresetsLenient(settings.overlayPresets).find((preset) => preset.id === id && preset.gameId === gameId);
}

function resolveActiveLayout(settings: AppSettings, gameId: GameId, monitors: readonly OverlayHostMonitor[]): ActiveOverlayLayout {
  const starter = (kind: OverlayStarterKind): ActiveOverlayLayout => ({
    gameId,
    selection: starterSelection(kind),
    layout: starterPresetLayout(kind, gameId, settings.unit, monitors.find((monitor) => monitor.primary) ?? SCREEN_WITHOUT_HOST),
  });
  const selection = parseOverlaySelectionsLenient(settings.overlayActiveLayouts)[gameId] ?? DEFAULT_OVERLAY_SELECTION;
  const kind = starterKindOf(selection);
  if (kind) return starter(kind);
  const preset = findPreset(settings, gameId, selection);
  return preset ? { gameId, selection, layout: preset.layout } : starter("race");
}

export function getActiveOverlayLayout(gameId: GameId, monitors: readonly OverlayHostMonitor[]): ActiveOverlayLayout {
  return resolveActiveLayout(loadOverlaySettings(), gameId, monitors);
}

/** Returns null, storing nothing, when the game has no such layout. */
export function selectOverlayLayout(gameId: GameId, selection: OverlayLayoutSelection, monitors: readonly OverlayHostMonitor[]): ActiveOverlayLayout | null {
  const settings = loadOverlaySettings();
  if (!starterKindOf(selection) && !findPreset(settings, gameId, selection)) return null;
  const selections = parseOverlaySelectionsLenient(settings.overlayActiveLayouts);
  if (selections[gameId] === selection) return resolveActiveLayout(settings, gameId, monitors);
  const updated: AppSettings = { ...settings, overlayActiveLayouts: { ...selections, [gameId]: selection } };
  saveSettings(updated);
  announceActiveOverlayLayoutChange();
  return resolveActiveLayout(updated, gameId, monitors);
}

export function getLastOverlayGameId(): GameId | null {
  return loadSettings({ syncLaunchOnLogin: false }).overlayLastGameId;
}

/** Best effort: a failed write must not stop the running game's layout from showing. */
export function rememberOverlayGame(gameId: GameId): void {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  if (settings.overlayLastGameId === gameId || didSettingsLoadFail()) return;
  try {
    saveSettings({ ...settings, overlayLastGameId: gameId });
  } catch (error) {
    console.error("[Overlays] Could not remember the running game:", error);
  }
}

/** Starter layouts use the driver's unit setting, so changing it changes them. */
export function watchOverlayUnit(): () => void {
  let unit = loadSettings({ syncLaunchOnLogin: false }).unit;
  return subscribeSettingsSaved(() => {
    const next = loadSettings({ syncLaunchOnLogin: false }).unit;
    if (next === unit) return;
    unit = next;
    announceActiveOverlayLayoutChange();
  });
}

import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";

export function getOverlayHostRemembered(): boolean {
  return loadSettings({ syncLaunchOnLogin: false }).overlayHostRunning;
}

export function setOverlayHostRemembered(running: boolean): void {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  if (settings.overlayHostRunning === running) return;
  saveSettings({ ...settings, overlayHostRunning: running });
}

export function getOverlayHideHotkey(): string {
  return loadSettings({ syncLaunchOnLogin: false }).overlayHideHotkey;
}

export function setOverlayHideHotkey(hotkey: string): void {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  if (settings.overlayHideHotkey === hotkey) return;
  saveSettings({ ...settings, overlayHideHotkey: hotkey });
}

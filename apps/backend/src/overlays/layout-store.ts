import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { parseOverlayLayoutLenient, parseOverlayLayoutStrict, type OverlayLayoutV1 } from "@raceiq/shared/overlays/layout";

const listeners = new Set<(layout: OverlayLayoutV1) => void>();

/** Lenient read: unknown placements are dropped, the file is not rewritten. */
export function getOverlayLayout(): OverlayLayoutV1 {
  return parseOverlayLayoutLenient(loadSettings({ syncLaunchOnLogin: false }).overlayLayout);
}

function persist(layout: OverlayLayoutV1): OverlayLayoutV1 {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  saveSettings({ ...settings, overlayLayout: layout });
  wsManager.broadcastNotification({ type: "overlay-layout-updated" });
  for (const listener of [...listeners]) listener(layout);
  return layout;
}

export function saveOverlayLayout(layout: OverlayLayoutV1): OverlayLayoutV1 {
  return persist(layout);
}

export function updateOverlayPlacementBounds(bounds: {
  id: string;
  monitor: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}): OverlayLayoutV1 | null {
  const current = getOverlayLayout();
  if (!current.placements.some((placement) => placement.id === bounds.id)) return null;
  const next = parseOverlayLayoutStrict({
    ...current,
    placements: current.placements.map((placement) =>
      placement.id === bounds.id
        ? { ...placement, monitor: bounds.monitor, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
        : placement,
    ),
  });
  return next ? persist(next) : null;
}

export function onOverlayLayoutChanged(listener: (layout: OverlayLayoutV1) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOverlayHostRemembered(): boolean {
  return loadSettings({ syncLaunchOnLogin: false }).overlayHostRunning;
}

export function setOverlayHostRemembered(running: boolean): void {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  if (settings.overlayHostRunning === running) return;
  saveSettings({ ...settings, overlayHostRunning: running });
}

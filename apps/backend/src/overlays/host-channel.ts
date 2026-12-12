import type { OverlayHostReason, OverlayHostStatus, OverlayLayoutV1 } from "@raceiq/shared/overlays/layout";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { serverReleaseFeatures } from "@raceiq/runtime-config/release-features";
import {
  getOverlayHostRemembered,
  getOverlayLayout,
  onOverlayLayoutChanged,
  setOverlayHostRemembered,
  updateOverlayPlacementBounds,
} from "./layout-store";

export const OVERLAY_APPLY_TIMEOUT_MS = 10_000;

export interface OverlayMonitor { id: string; width: number; height: number; primary: boolean }

export interface OverlayHostChannelDeps {
  platform: string;
  env: Record<string, string | undefined>;
  featureEnabled: boolean;
  /** Writes one complete line (including newline) to the host. */
  write(line: string): void;
  broadcast(message: { type: "overlay-host-status"; status: OverlayHostStatus }): void;
  setTimer(fn: () => void, ms: number): () => void;
  applyTimeoutMs: number;
  layoutStore: {
    getLayout(): OverlayLayoutV1;
    updateBounds(b: { id: string; monitor: string | null; x: number; y: number; width: number; height: number }): OverlayLayoutV1 | null;
    onChanged(listener: (layout: OverlayLayoutV1) => void): () => void;
    getRemembered(): boolean;
    setRemembered(running: boolean): void;
  };
}

export interface OverlayHostChannel {
  getStatus(): OverlayHostStatus;
  getMonitors(): readonly OverlayMonitor[];
  /** Subscribes to layout changes and resumes remembered overlays. */
  init(): void;
  start(): OverlayHostStatus;
  stop(): OverlayHostStatus;
  /** Returns null when overlays are not running. */
  setEditing(editing: boolean): OverlayHostStatus | null;
  handleMessage(message: unknown): void;
}

function unsupportedReason(deps: OverlayHostChannelDeps): OverlayHostReason | null {
  if (deps.platform !== "win32") return "platform";
  if (!deps.featureEnabled) return "feature-disabled";
  if (deps.env.RACEIQ_DESKTOP_OVERLAYS !== "1") return "no-desktop-host";
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMonitors(value: unknown): OverlayMonitor[] {
  if (!Array.isArray(value)) return [];
  const monitors: OverlayMonitor[] = [];
  for (const m of value) {
    if (isRecord(m) && typeof m.id === "string" && typeof m.width === "number" && typeof m.height === "number") {
      monitors.push({ id: m.id, width: m.width, height: m.height, primary: m.primary === true });
    }
  }
  return monitors;
}

export function createOverlayHostChannel(deps: OverlayHostChannelDeps): OverlayHostChannel {
  const fixedReason = unsupportedReason(deps);
  let state: OverlayHostStatus["state"] = fixedReason ? "unsupported" : "stopped";
  let reason: OverlayHostReason | undefined = fixedReason ?? undefined;
  let editing = false;
  let monitors: OverlayMonitor[] = [];
  let cancelTimer: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;

  const status = (): OverlayHostStatus => (reason ? { state, reason, editing } : { state, editing });

  const clearTimer = () => { cancelTimer?.(); cancelTimer = null; };

  const setState = (next: OverlayHostStatus["state"], nextReason: OverlayHostReason | undefined, nextEditing: boolean) => {
    if (state === next && reason === nextReason && editing === nextEditing) return;
    state = next;
    reason = nextReason;
    editing = nextEditing;
    deps.broadcast({ type: "overlay-host-status", status: status() });
  };

  const fail = () => {
    clearTimer();
    monitors = [];
    setState("failed", "window-error", false);
  };

  const emitApply = (running: boolean) => {
    const layout = deps.layoutStore.getLayout();
    try {
      deps.write(`${JSON.stringify({ type: "raceiq-overlay", protocolVersion: 1, command: "apply", running, editing, layout })}\n`);
    } catch (error) {
      console.error("[Overlays] Could not reach desktop host:", error);
      if (running) fail();
      return;
    }
    clearTimer();
    if (running) {
      cancelTimer = deps.setTimer(() => { cancelTimer = null; fail(); }, deps.applyTimeoutMs);
    }
  };

  const active = () => state === "starting" || state === "running";

  const start = (): OverlayHostStatus => {
    if (state === "unsupported" || active()) return status();
    setState("starting", undefined, false);
    deps.layoutStore.setRemembered(true);
    emitApply(true);
    return status();
  };

  const stop = (): OverlayHostStatus => {
    if (state === "unsupported") return status();
    const wasStopped = state === "stopped";
    clearTimer();
    monitors = [];
    deps.layoutStore.setRemembered(false);
    if (wasStopped) return status();
    editing = false;
    emitApply(false);
    setState("stopped", undefined, false);
    return status();
  };

  return {
    getStatus: status,
    getMonitors: () => monitors,
    init() {
      if (state === "unsupported") return;
      unsubscribe?.();
      unsubscribe = deps.layoutStore.onChanged(() => { if (active()) emitApply(true); });
      if (deps.layoutStore.getRemembered()) start();
    },
    start,
    stop,
    setEditing(next) {
      if (state !== "running") return null;
      if (next !== editing) {
        editing = next;
        deps.broadcast({ type: "overlay-host-status", status: status() });
        emitApply(true);
      }
      return status();
    },
    handleMessage(message) {
      if (!isRecord(message) || typeof message.type !== "string" || state === "unsupported") return;
      switch (message.type) {
        case "overlay-applied":
          if (!active()) return;
          clearTimer();
          monitors = parseMonitors(message.monitors);
          setState("running", undefined, editing);
          return;
        case "overlay-bounds": {
          const { id, monitor, x, y, width, height } = message;
          if (typeof id !== "string" || (monitor !== null && typeof monitor !== "string")) return;
          if (![x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) return;
          deps.layoutStore.updateBounds({ id, monitor, x: x as number, y: y as number, width: width as number, height: height as number });
          return;
        }
        case "overlay-editing":
          if (state !== "running" || typeof message.editing !== "boolean" || message.editing === editing) return;
          setState("running", undefined, message.editing);
          emitApply(true);
          return;
        case "overlay-error":
          if (!active()) return;
          fail();
          return;
      }
    },
  };
}

export const overlayHostChannel = createOverlayHostChannel({
  platform: process.platform,
  env: process.env,
  featureEnabled: serverReleaseFeatures.gameOverlays,
  write: (line) => { process.stdout.write(line); },
  broadcast: (message) => wsManager.broadcastNotification(message),
  setTimer: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
  applyTimeoutMs: OVERLAY_APPLY_TIMEOUT_MS,
  layoutStore: {
    getLayout: getOverlayLayout,
    updateBounds: updateOverlayPlacementBounds,
    onChanged: onOverlayLayoutChanged,
    getRemembered: getOverlayHostRemembered,
    setRemembered: setOverlayHostRemembered,
  },
});

export function startOverlayHostChannel(): void {
  overlayHostChannel.init();
}

export function handleOverlayHostMessage(message: unknown): void {
  overlayHostChannel.handleMessage(message);
}

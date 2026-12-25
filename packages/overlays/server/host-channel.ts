import { EMPTY_OVERLAY_LAYOUT, type OverlayHostMonitor, type OverlayHostReason, type OverlayHostStatus, type OverlayLayoutV1 } from "../contracts/layout";
import { writeStdout } from "@raceiq/backend-core/runtime/stdout";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import { getRunningGame, subscribeRunningGame } from "@raceiq/backend-core/games/running-game";
import type { GameId } from "@raceiq/shared/games/ids";
import { getOverlayHideHotkey, getOverlayHostRemembered, setOverlayHideHotkey, setOverlayHostRemembered } from "./host-store";
import { getActiveOverlayLayout, getLastOverlayGameId, onActiveOverlayLayoutChanged, rememberOverlayGame, watchOverlayUnit } from "./layout-store";

const OVERLAY_APPLY_TIMEOUT_MS = 10_000;

export interface OverlayHostChannelDeps {
  platform: string;
  env: Record<string, string | undefined>;
  featureEnabled: boolean;
  /** Writes one complete line (including newline) to the host. */
  write(line: string): void;
  broadcast(message: { type: "overlay-host-status"; status: OverlayHostStatus } | { type: "overlay-layout-updated" }): void;
  setTimer(fn: () => void, ms: number): () => void;
  applyTimeoutMs: number;
  /** Lower-case executable names without `.exe`; overlays show only while one of them is in front. */
  gameProcesses(): string[];
  games: {
    running(): GameId | null;
    onRunningChanged(listener: (gameId: GameId | null) => void): () => void;
    lastSeen(): GameId | null;
    remember(gameId: GameId): void;
  };
  layouts: {
    getActive(gameId: GameId, monitors: readonly OverlayHostMonitor[]): OverlayLayoutV1;
    /** The store announces its own changes to clients; the channel only re-applies. */
    onChanged(listener: () => void): () => void;
  };
  hostStore: {
    getRemembered(): boolean;
    setRemembered(running: boolean): void;
    getHideHotkey(): string;
    setHideHotkey(hotkey: string): void;
  };
}

interface OverlayHostChannel {
  getStatus(): OverlayHostStatus;
  getMonitors(): readonly OverlayHostMonitor[];
  /** The game whose layout is on screen; null until RaceIQ has seen a game. */
  getDisplayedGameId(): GameId | null;
  /** Subscribes to game and layout changes and resumes remembered overlays. */
  init(): void;
  start(): OverlayHostStatus;
  stop(): OverlayHostStatus;
  /** Edits `gameId`, or the displayed game without one. Returns null when overlays are not running. */
  setEditing(editing: boolean, gameId?: GameId): OverlayHostStatus | null;
  /** Ignored unless overlays are running, not editing, and the layout has an enabled menu placement. */
  setMenuOpen(open: boolean): void;
  /** Persists the hotkey and re-applies while active; accepted in every state. */
  setHideHotkey(hotkey: string): OverlayHostStatus;
  /** Releases the hide hotkey while the dashboard records a new one; cleared by stop and setHideHotkey. */
  suspendHideHotkey(suspended: boolean): void;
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

function parseMonitors(value: unknown): OverlayHostMonitor[] {
  if (!Array.isArray(value)) return [];
  const monitors: OverlayHostMonitor[] = [];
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
  /** Fixed when editing begins, so a game change cannot move edits to another game. */
  let editedGame: { gameId: GameId | null } | null = null;
  let announcedGameId: GameId | null = null;
  let menuOpen = false;
  let hideHotkeyRegistered = true;
  let hideHotkeySuspended = false;
  let monitors: OverlayHostMonitor[] = [];
  let cancelTimer: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;

  const displayedGameId = () => (editedGame ? editedGame.gameId : deps.games.running() ?? deps.games.lastSeen());

  const displayedLayout = (): OverlayLayoutV1 => {
    const gameId = displayedGameId();
    return gameId ? deps.layouts.getActive(gameId, monitors) : EMPTY_OVERLAY_LAYOUT;
  };

  const announceLayout = () => {
    announcedGameId = displayedGameId();
    deps.broadcast({ type: "overlay-layout-updated" });
  };

  /** Returns whether another game is displayed than the clients were last told about. */
  const announceGameChange = (): boolean => {
    if (displayedGameId() === announcedGameId) return false;
    announceLayout();
    return true;
  };

  const status = (): OverlayHostStatus => {
    const hideHotkey = deps.hostStore.getHideHotkey();
    return reason
      ? { state, reason, editing, monitors, hideHotkey, hideHotkeyRegistered }
      : { state, editing, monitors, hideHotkey, hideHotkeyRegistered };
  };

  const clearTimer = () => { cancelTimer?.(); cancelTimer = null; };

  const setState = (next: OverlayHostStatus["state"], nextReason: OverlayHostReason | undefined, nextEditing: boolean) => {
    if (!nextEditing) editedGame = null;
    if (state === next && reason === nextReason && editing === nextEditing) return;
    state = next;
    reason = nextReason;
    editing = nextEditing;
    deps.broadcast({ type: "overlay-host-status", status: status() });
  };

  /** Ends editing and forgets the monitors, either of which can change the displayed layout. */
  const deactivate = (next: "failed" | "stopped", nextReason: OverlayHostReason | undefined) => {
    const hadMonitors = monitors.length > 0;
    monitors = [];
    setState(next, nextReason, false);
    if (hadMonitors) announceLayout();
    else announceGameChange();
  };

  const fail = () => {
    clearTimer();
    deactivate("failed", "window-error");
  };

  const emitApply = (running: boolean) => {
    const layout = displayedLayout();
    if (!running || editing || !layout.placements.some((p) => p.widget === "menu" && p.enabled)) menuOpen = false;
    try {
      deps.write(`${JSON.stringify({ type: "raceiq-overlay", protocolVersion: 1, command: "apply", running, editing, menuOpen, gameProcesses: deps.gameProcesses(), hideHotkey: hideHotkeySuspended ? undefined : deps.hostStore.getHideHotkey(), layout })}\n`);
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
    deps.hostStore.setRemembered(true);
    emitApply(true);
    return status();
  };

  const stop = (): OverlayHostStatus => {
    if (state === "unsupported") return status();
    const wasStopped = state === "stopped";
    clearTimer();
    hideHotkeyRegistered = true;
    hideHotkeySuspended = false;
    deps.hostStore.setRemembered(false);
    if (wasStopped) return status();
    deactivate("stopped", undefined);
    emitApply(false);
    return status();
  };

  const onApplied = (message: Record<string, unknown>) => {
    if (!active()) return;
    clearTimer();
    const next = parseMonitors(message.monitors);
    const monitorsChanged = JSON.stringify(next) !== JSON.stringify(monitors);
    monitors = next;
    if (state === "running" && monitorsChanged) deps.broadcast({ type: "overlay-host-status", status: status() });
    setState("running", undefined, editing);
    if (monitorsChanged) {
      announceLayout();
      emitApply(true);
    }
  };

  const changeEditing = (next: boolean, gameId = displayedGameId()) => {
    editedGame = next ? { gameId } : null;
    menuOpen = false;
    setState("running", undefined, next);
    announceGameChange();
    emitApply(true);
  };

  const onEditing = (message: Record<string, unknown>) => {
    if (state !== "running" || typeof message.editing !== "boolean" || message.editing === editing) return;
    changeEditing(message.editing);
  };

  const onError = () => {
    if (active()) fail();
  };

  const onHideHotkey = (message: Record<string, unknown>) => {
    if (!active()) return;
    if (typeof message.registered !== "boolean" || message.hotkey !== deps.hostStore.getHideHotkey()) return;
    if (message.registered === hideHotkeyRegistered) return;
    hideHotkeyRegistered = message.registered;
    deps.broadcast({ type: "overlay-host-status", status: status() });
  };

  const messageHandlers = new Map<string, (message: Record<string, unknown>) => void>([
    ["overlay-applied", onApplied],
    ["overlay-editing", onEditing],
    ["overlay-error", onError],
    ["overlay-hide-hotkey", onHideHotkey],
  ]);

  return {
    getStatus: status,
    getMonitors: () => monitors,
    getDisplayedGameId: displayedGameId,
    init() {
      unsubscribe?.();
      const running = deps.games.running();
      if (running) deps.games.remember(running);
      announcedGameId = displayedGameId();
      // Browser views follow the running game too, so this also runs where overlay windows are unsupported.
      const unsubscribeGames = deps.games.onRunningChanged((gameId) => {
        if (gameId) deps.games.remember(gameId);
        if (announceGameChange() && active()) emitApply(true);
      });
      const unsubscribeLayouts = deps.layouts.onChanged(() => { if (active()) emitApply(true); });
      unsubscribe = () => { unsubscribeGames(); unsubscribeLayouts(); };
      if (state === "unsupported") return;
      if (deps.hostStore.getRemembered()) start();
    },
    start,
    stop,
    setEditing(next, gameId) {
      if (state !== "running") return null;
      if (next !== editing) changeEditing(next, gameId);
      return status();
    },
    setMenuOpen(open) {
      if (state !== "running" || editing || open === menuOpen) return;
      if (open && !displayedLayout().placements.some((p) => p.widget === "menu" && p.enabled)) return;
      menuOpen = open;
      emitApply(true);
    },
    setHideHotkey(hotkey) {
      deps.hostStore.setHideHotkey(hotkey);
      hideHotkeyRegistered = true;
      hideHotkeySuspended = false;
      deps.broadcast({ type: "overlay-host-status", status: status() });
      if (active()) emitApply(true);
      return status();
    },
    suspendHideHotkey(suspended) {
      if (suspended === hideHotkeySuspended || (suspended && !active())) return;
      hideHotkeySuspended = suspended;
      if (active()) emitApply(true);
    },
    handleMessage(message) {
      if (!isRecord(message) || typeof message.type !== "string" || state === "unsupported") return;
      messageHandlers.get(message.type)?.(message);
    },
  };
}

export const overlayHostChannel = createOverlayHostChannel({
  platform: process.platform,
  env: process.env,
  featureEnabled: featureFlags().gameOverlays,
  write: writeStdout,
  broadcast: (message) => wsManager.broadcastNotification(message),
  setTimer: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
  applyTimeoutMs: OVERLAY_APPLY_TIMEOUT_MS,
  gameProcesses: () => [...new Set(getAllServerGames().flatMap((game) => game.processNames ?? []).map((name) => name.replace(/\.exe$/i, "").toLowerCase()))],
  games: {
    running: () => getRunningGame()?.id ?? null,
    onRunningChanged: subscribeRunningGame,
    lastSeen: getLastOverlayGameId,
    remember: rememberOverlayGame,
  },
  layouts: {
    getActive: (gameId, monitors) => getActiveOverlayLayout(gameId, monitors).layout,
    onChanged: onActiveOverlayLayoutChanged,
  },
  hostStore: {
    getRemembered: getOverlayHostRemembered,
    setRemembered: setOverlayHostRemembered,
    getHideHotkey: getOverlayHideHotkey,
    setHideHotkey: setOverlayHideHotkey,
  },
});

export function startOverlayHostChannel(): void {
  watchOverlayUnit();
  overlayHostChannel.init();
}

export function handleOverlayHostMessage(message: unknown): void {
  overlayHostChannel.handleMessage(message);
}

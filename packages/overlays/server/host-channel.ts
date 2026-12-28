import { EMPTY_OVERLAY_LAYOUT, type OverlayHostMonitor, type OverlayHostReason, type OverlayHostStatus, type OverlayLayoutV1 } from "../contracts/layout";
import { writeStdout } from "@raceiq/backend-core/runtime/stdout";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { onExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import { getOpenRunView } from "@raceiq/backend-core/experiments/run-service";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { OVERLAY_EDIT_HOTKEY } from "@raceiq/runtime-config/overlay-hide-hotkey";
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
  /** Whether the experiment widget currently has buttons to click. */
  experimentClicks: {
    enabled: boolean;
    load(): Promise<ExperimentRunView | null>;
    onRunChanged(listener: (run: ExperimentRunView) => void): () => void;
  };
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
  /** The global key to hold for talking, or null to give it back to the game. Independent of overlays running. */
  setTalkKeyWanted(key: string | null): void;
  /** Reports each change of the hold; any end of the registration while held reports false. */
  subscribeTalkKey(listener: (held: boolean) => void): () => void;
  handleMessage(message: unknown): void;
  /** The desktop host closed its channel; no further messages will arrive. */
  handleHostClosed(): void;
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
  let talkHost = deps.platform === "win32" && deps.env.RACEIQ_DESKTOP_OVERLAYS === "1";
  let talkKey: string | null = null;
  let sentTalkKey: string | null = null;
  let talkKeyRegistered = true;
  let talkKeyHeld = false;
  const talkKeyListeners = new Set<(held: boolean) => void>();
  let unsubscribeRun: (() => void) | null = null;
  let experimentOpen = false;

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
    const common = { editing, monitors, hideHotkey, hideHotkeyRegistered, talkKey, talkKeyRegistered: talkHost ? talkKeyRegistered : null };
    return reason ? { state, reason, ...common } : { state, ...common };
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
      deps.write(`${JSON.stringify({ type: "raceiq-overlay", protocolVersion: 1, command: "apply", running, editing, menuOpen, experimentActions: experimentOpen, gameProcesses: deps.gameProcesses(), hideHotkey: hideHotkeySuspended ? undefined : deps.hostStore.getHideHotkey(), layout })}\n`);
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

  const setTalkKeyHeld = (held: boolean) => {
    if (held === talkKeyHeld) return;
    talkKeyHeld = held;
    for (const listener of talkKeyListeners) listener(held);
  };

  const setTalkKeyRegistered = (registered: boolean) => {
    if (registered !== talkKeyRegistered) {
      talkKeyRegistered = registered;
      deps.broadcast({ type: "overlay-host-status", status: status() });
    }
    if (!registered) setTalkKeyHeld(false);
  };

  /** Sends the wanted key to the host, or none while it conflicts with an overlay hotkey. */
  const syncTalkKey = () => {
    if (!talkHost) return;
    const conflict = talkKey !== null && (talkKey === OVERLAY_EDIT_HOTKEY || talkKey === deps.hostStore.getHideHotkey());
    const next = conflict ? null : talkKey;
    const changed = next !== sentTalkKey;
    let registered = !conflict;
    if (changed || (next !== null && !talkKeyRegistered)) {
      sentTalkKey = next;
      try {
        deps.write(`${JSON.stringify({ type: "raceiq-talk-key", protocolVersion: 1, hotkey: next })}\n`);
      } catch (error) {
        console.error("[Overlays] Could not send the talk key to the desktop host:", error);
        sentTalkKey = null;
        registered = talkKey === null;
      }
    }
    setTalkKeyRegistered(registered);
    // Last, because a listener may ask for another key.
    if (changed) setTalkKeyHeld(false);
  };

  const active = () => state === "starting" || state === "running";

  const trackExperimentRun = (run: ExperimentRunView | null) => {
    const open = run !== null && run.gameId === "ac-evo" && run.state !== "ended";
    if (open === experimentOpen) return;
    experimentOpen = open;
    if (active()) emitApply(true);
  };

  const watchExperimentRun = () => {
    if (!deps.experimentClicks.enabled) return;
    let changed = false;
    unsubscribeRun?.();
    unsubscribeRun = deps.experimentClicks.onRunChanged((run) => {
      changed = true;
      trackExperimentRun(run);
    });
    deps.experimentClicks.load().then(
      (run) => { if (!changed) trackExperimentRun(run); },
      (error: unknown) => console.error("[Overlays] Could not read the open experiment run:", error),
    );
  };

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

  const onTalkKey = (message: Record<string, unknown>) => {
    if (typeof message.held === "boolean" && sentTalkKey !== null && message.hotkey === sentTalkKey) setTalkKeyHeld(message.held);
  };

  const onTalkKeyRegistered = (message: Record<string, unknown>) => {
    if (typeof message.registered === "boolean" && sentTalkKey !== null && message.hotkey === sentTalkKey) setTalkKeyRegistered(message.registered);
  };

  const talkKeyHandlers = new Map<string, (message: Record<string, unknown>) => void>([
    ["talk-key", onTalkKey],
    ["talk-key-registered", onTalkKeyRegistered],
  ]);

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
      watchExperimentRun();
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
      // The host must drop a key from its old use before it registers the key for its new one.
      if (hotkey === talkKey) syncTalkKey();
      if (active()) emitApply(true);
      if (hotkey !== talkKey) syncTalkKey();
      return status();
    },
    suspendHideHotkey(suspended) {
      if (suspended === hideHotkeySuspended || (suspended && !active())) return;
      hideHotkeySuspended = suspended;
      if (active()) emitApply(true);
    },
    setTalkKeyWanted(key) {
      const next = key || null;
      const changed = next !== talkKey;
      talkKey = next;
      if (changed) deps.broadcast({ type: "overlay-host-status", status: status() });
      syncTalkKey();
    },
    subscribeTalkKey(listener) {
      talkKeyListeners.add(listener);
      return () => { talkKeyListeners.delete(listener); };
    },
    handleMessage(message) {
      if (!isRecord(message) || typeof message.type !== "string") return;
      if (talkHost) talkKeyHandlers.get(message.type)?.(message);
      if (state !== "unsupported") messageHandlers.get(message.type)?.(message);
    },
    handleHostClosed() {
      if (!talkHost) return;
      talkHost = false;
      sentTalkKey = null;
      setTalkKeyHeld(false);
      deps.broadcast({ type: "overlay-host-status", status: status() });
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
  experimentClicks: {
    enabled: featureFlags().experimentOverlayActions,
    load: getOpenRunView,
    onRunChanged: (listener) => onExperimentRunEvent((event) => { if (event.kind !== "setup-found") listener(event.run); }),
  },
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

export function handleOverlayHostClosed(): void {
  overlayHostChannel.handleHostClosed();
}

export function setTalkKeyWanted(key: string | null): void {
  overlayHostChannel.setTalkKeyWanted(key);
}

export function subscribeTalkKey(listener: (held: boolean) => void): () => void {
  return overlayHostChannel.subscribeTalkKey(listener);
}

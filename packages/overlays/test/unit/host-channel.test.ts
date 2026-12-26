import { describe, expect, test } from "bun:test";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { SAMPLE_EXPERIMENT_RUN } from "../../ui/lib/experiment-run";
import { EMPTY_OVERLAY_LAYOUT, type OverlayHostStatus, type OverlayLayoutV1 } from "../../contracts/layout";
import { createOverlayHostChannel, type OverlayHostChannelDeps } from "../../server/host-channel";

function harness(overrides: Partial<Pick<OverlayHostChannelDeps, "platform" | "env" | "featureEnabled">> & { remembered?: boolean; layout?: OverlayLayoutV1; experimentClicks?: boolean } = {}) {
  const lines: Record<string, unknown>[] = [];
  const broadcasts: OverlayHostStatus[] = [];
  const listeners = new Set<(l: OverlayLayoutV1) => void>();
  let remembered = overrides.remembered ?? false;
  let hideHotkey = "Alt+1";
  let layout = overrides.layout ?? EMPTY_OVERLAY_LAYOUT;
  let timer: (() => void) | null = null;
  let timerCancelled = false;
  let publishRun: (run: ExperimentRunView) => void = () => {};
  const channel = createOverlayHostChannel({
    platform: overrides.platform ?? "win32",
    env: overrides.env ?? { RACEIQ_DESKTOP_OVERLAYS: "1" },
    featureEnabled: overrides.featureEnabled ?? true,
    write: (line) => { expect(line.endsWith("\n")).toBe(true); lines.push(JSON.parse(line)); },
    broadcast: (m) => broadcasts.push(m.status),
    setTimer: (fn) => { timer = fn; timerCancelled = false; return () => { timerCancelled = true; timer = null; }; },
    applyTimeoutMs: 10_000,
    experimentClicks: {
      enabled: overrides.experimentClicks ?? false,
      load: async () => null,
      onRunChanged: (listener) => { publishRun = listener; return () => {}; },
    },
    gameProcesses: () => ["f1_25"],
    layoutStore: {
      getLayout: () => layout,
      onChanged: (l) => { listeners.add(l); return () => listeners.delete(l); },
      getRemembered: () => remembered,
      setRemembered: (r) => { remembered = r; },
      getHideHotkey: () => hideHotkey,
      setHideHotkey: (h) => { hideHotkey = h; },
    },
  });
  return {
    channel, lines, broadcasts, listeners,
    publishRun: (run: ExperimentRunView) => publishRun(run),
    setLayout: (l: OverlayLayoutV1) => { layout = l; for (const fn of listeners) fn(l); },
    remembered: () => remembered,
    fireTimer: () => timer?.(),
    timerArmed: () => timer !== null && !timerCancelled,
  };
}

const HK = { monitors: [], hideHotkey: "Alt+1", hideHotkeyRegistered: true, talkKey: null, talkKeyRegistered: true };

describe("overlay host status", () => {
  test.each([
    [{ platform: "darwin" }, "platform", null],
    [{ featureEnabled: false }, "feature-disabled", true],
    [{ env: {} }, "no-desktop-host", null],
  ] as const)("unsupported %j -> %s", (override, reason, talkKeyRegistered) => {
    const h = harness(override);
    expect(h.channel.getStatus()).toEqual({ state: "unsupported", reason, editing: false, ...HK, talkKeyRegistered });
    expect(h.channel.start().state).toBe("unsupported");
    expect(h.lines).toHaveLength(0);
    expect(h.channel.setEditing(true)).toBeNull();
  });

  test("platform wins over feature and host reasons", () => {
    expect(harness({ platform: "linux", featureEnabled: false, env: {} }).channel.getStatus().reason).toBe("platform");
    expect(harness({ featureEnabled: false, env: {} }).channel.getStatus().reason).toBe("feature-disabled");
  });

  test("start -> starting -> running; second start emits nothing", () => {
    const h = harness();
    expect(h.channel.getStatus()).toEqual({ state: "stopped", editing: false, ...HK });
    expect(h.channel.start()).toEqual({ state: "starting", editing: false, ...HK });
    expect(h.remembered()).toBe(true);
    expect(h.lines).toEqual([{ type: "raceiq-overlay", protocolVersion: 1, command: "apply", running: true, editing: false, menuOpen: false, experimentActions: false, gameProcesses: ["f1_25"], hideHotkey: "Alt+1", layout: EMPTY_OVERLAY_LAYOUT }]);
    expect(h.channel.start().state).toBe("starting");
    expect(h.lines).toHaveLength(1);
    h.channel.handleMessage({ type: "overlay-applied", monitors: [{ id: "m1", width: 1920, height: 1080, primary: true }] });
    expect(h.channel.getStatus()).toEqual({ state: "running", editing: false, ...HK, monitors: [{ id: "m1", width: 1920, height: 1080, primary: true }] });
    expect(h.channel.getMonitors()).toEqual([{ id: "m1", width: 1920, height: 1080, primary: true }]);
    expect(h.timerArmed()).toBe(false);
    h.channel.start();
    expect(h.lines).toHaveLength(1);
    expect(h.broadcasts.map((s) => s.state)).toEqual(["starting", "running"]);
  });

  test("stop emits apply false, clears memory, idempotent", () => {
    const h = harness();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-applied", monitors: [] });
    h.channel.setEditing(true);
    const before = h.lines.length;
    expect(h.channel.stop()).toEqual({ state: "stopped", editing: false, ...HK });
    expect(h.lines.at(-1)).toMatchObject({ command: "apply", running: false, editing: false });
    expect(h.lines).toHaveLength(before + 1);
    expect(h.remembered()).toBe(false);
    h.channel.stop();
    expect(h.lines).toHaveLength(before + 1);
  });

  test("editing needs running; toggles and re-applies", () => {
    const h = harness();
    expect(h.channel.setEditing(true)).toBeNull();
    h.channel.start();
    expect(h.channel.setEditing(true)).toBeNull();
    h.channel.handleMessage({ type: "overlay-applied", monitors: [] });
    expect(h.channel.setEditing(true)).toEqual({ state: "running", editing: true, ...HK });
    expect(h.lines.at(-1)).toMatchObject({ running: true, editing: true });
    h.channel.handleMessage({ type: "overlay-editing", editing: false });
    expect(h.channel.getStatus().editing).toBe(false);
    expect(h.broadcasts.at(-1)).toEqual({ state: "running", editing: false, ...HK });
  });

  test("host overlay-editing re-applies with new value only on change", () => {
    const h = harness();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-editing", editing: true });
    expect(h.lines).toHaveLength(1);
    h.channel.handleMessage({ type: "overlay-applied", monitors: [] });
    h.channel.handleMessage({ type: "overlay-editing", editing: true });
    expect(h.lines).toHaveLength(2);
    expect(h.lines.at(-1)).toMatchObject({ running: true, editing: true });
    h.channel.handleMessage({ type: "overlay-editing", editing: true });
    expect(h.lines).toHaveLength(2);
  });

  test("overlay-error -> failed/window-error, start retries", () => {
    const h = harness();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-applied", monitors: [] });
    h.channel.setEditing(true);
    h.channel.handleMessage({ type: "overlay-error", code: "window-error", message: "boom" });
    expect(h.channel.getStatus()).toEqual({ state: "failed", reason: "window-error", editing: false, ...HK });
    expect(h.channel.start()).toEqual({ state: "starting", editing: false, ...HK });
  });

  test("apply timeout fails after no overlay-applied", () => {
    const h = harness();
    h.channel.start();
    expect(h.timerArmed()).toBe(true);
    h.fireTimer();
    expect(h.channel.getStatus()).toEqual({ state: "failed", reason: "window-error", editing: false, ...HK });
  });

  test("layout changes re-apply only while active", () => {
    const h = harness();
    h.channel.init();
    for (const l of h.listeners) l(EMPTY_OVERLAY_LAYOUT);
    expect(h.lines).toHaveLength(0);
    h.channel.start();
    for (const l of h.listeners) l(EMPTY_OVERLAY_LAYOUT);
    expect(h.lines).toHaveLength(2);
  });

  test("remembered running resumes at init", () => {
    const h = harness({ remembered: true });
    h.channel.init();
    expect(h.channel.getStatus().state).toBe("starting");
    const off = harness({ remembered: true, platform: "darwin" });
    off.channel.init();
    expect(off.lines).toHaveLength(0);
  });

  test("HK1: default status reports Alt+1 registered, also when unsupported", () => {
    expect(harness().channel.getStatus()).toMatchObject(HK);
    expect(harness({ platform: "darwin" }).channel.getStatus()).toMatchObject({ ...HK, talkKeyRegistered: null });
  });

  test("HK2: setHideHotkey persists, broadcasts, re-applies only while active", () => {
    const h = harness();
    expect(h.channel.setHideHotkey("Ctrl+Shift+H")).toEqual({ state: "stopped", editing: false, ...HK, hideHotkey: "Ctrl+Shift+H" });
    expect(h.broadcasts.at(-1)?.hideHotkey).toBe("Ctrl+Shift+H");
    expect(h.lines).toHaveLength(0);
    h.channel.start();
    expect(h.lines.at(-1)).toMatchObject({ running: true, hideHotkey: "Ctrl+Shift+H" });
    h.channel.setHideHotkey("Alt+2");
    expect(h.lines).toHaveLength(2);
    expect(h.lines.at(-1)).toMatchObject({ hideHotkey: "Alt+2" });
  });

  test("suspending the hide hotkey omits it from apply until resumed, saved, or stopped", () => {
    const h = harness();
    h.channel.suspendHideHotkey(true);
    expect(h.lines).toHaveLength(0);
    h.channel.start();
    expect(h.lines.at(-1)).toMatchObject({ hideHotkey: "Alt+1" });
    h.channel.suspendHideHotkey(true);
    expect(h.lines.at(-1)).not.toHaveProperty("hideHotkey");
    h.channel.suspendHideHotkey(true);
    expect(h.lines).toHaveLength(2);
    h.channel.suspendHideHotkey(false);
    expect(h.lines.at(-1)).toMatchObject({ hideHotkey: "Alt+1" });
    h.channel.suspendHideHotkey(true);
    h.channel.setHideHotkey("Alt+2");
    expect(h.lines.at(-1)).toMatchObject({ hideHotkey: "Alt+2" });
    h.channel.suspendHideHotkey(true);
    h.channel.stop();
    h.channel.start();
    expect(h.lines.at(-1)).toMatchObject({ running: true, hideHotkey: "Alt+2" });
  });

  test("monitor changes from the host are broadcast", () => {
    const h = harness();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-applied", monitors: [{ id: "m1", width: 1920, height: 1080, primary: true }] });
    const before = h.broadcasts.length;
    h.channel.handleMessage({ type: "overlay-applied", monitors: [{ id: "m1", width: 1920, height: 1080, primary: true }] });
    expect(h.broadcasts).toHaveLength(before);
    h.channel.handleMessage({ type: "overlay-applied", monitors: [{ id: "m2", width: 2560, height: 1440, primary: true }] });
    expect(h.broadcasts.at(-1)?.monitors).toEqual([{ id: "m2", width: 2560, height: 1440, primary: true }]);
    expect(h.channel.stop().monitors).toEqual([]);
  });

  test("HK5: host registration report updates status for the stored hotkey only", () => {
    const h = harness();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-applied", monitors: [] });
    const before = h.broadcasts.length;
    h.channel.handleMessage({ type: "overlay-hide-hotkey", hotkey: "Alt+9", registered: false });
    h.channel.handleMessage({ type: "overlay-hide-hotkey", hotkey: "Alt+1", registered: "no" });
    expect(h.channel.getStatus().hideHotkeyRegistered).toBe(true);
    expect(h.broadcasts).toHaveLength(before);
    h.channel.handleMessage({ type: "overlay-hide-hotkey", hotkey: "Alt+1", registered: false });
    expect(h.channel.getStatus().hideHotkeyRegistered).toBe(false);
    expect(h.broadcasts.at(-1)?.hideHotkeyRegistered).toBe(false);
    h.channel.handleMessage({ type: "overlay-hide-hotkey", hotkey: "Alt+1", registered: false });
    expect(h.broadcasts).toHaveLength(before + 1);
    h.channel.setHideHotkey("Alt+2");
    expect(h.channel.getStatus().hideHotkeyRegistered).toBe(true);
    h.channel.handleMessage({ type: "overlay-hide-hotkey", hotkey: "Alt+2", registered: false });
    expect(h.channel.stop().hideHotkeyRegistered).toBe(true);
  });

  test("garbage messages ignored", () => {
    const h = harness();
    h.channel.start();
    for (const m of [null, 3, "x", [], {}, { type: 5 }, { type: "overlay-unknown" }]) h.channel.handleMessage(m);
    expect(h.channel.getStatus().state).toBe("starting");
  });
});

const MENU_LAYOUT: OverlayLayoutV1 = {
  version: 1,
  unit: "metric",
  placements: [{ id: "m", widget: "menu", enabled: true, monitor: null, x: 0, y: 0, width: 56, height: 56, opacity: 1 }],
};

describe("overlay menu open flag", () => {
  const menuOpenOf = (h: ReturnType<typeof harness>) => h.lines.at(-1)?.menuOpen;
  const running = (layout: OverlayLayoutV1 = MENU_LAYOUT) => {
    const h = harness({ layout });
    h.channel.init();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-applied", monitors: [] });
    return h;
  };

  test("B2: toggles in the next apply record", () => {
    const h = running();
    h.channel.setMenuOpen(true);
    expect(menuOpenOf(h)).toBe(true);
    h.channel.setMenuOpen(false);
    expect(menuOpenOf(h)).toBe(false);
  });

  test("resets on edit mode, stop, and a layout without menu", () => {
    const h = running();
    h.channel.setMenuOpen(true);
    h.channel.setEditing(true);
    expect(menuOpenOf(h)).toBe(false);
    h.channel.setEditing(false);
    expect(menuOpenOf(h)).toBe(false);
    h.channel.setMenuOpen(true);
    h.setLayout(EMPTY_OVERLAY_LAYOUT);
    expect(menuOpenOf(h)).toBe(false);
    h.setLayout(MENU_LAYOUT);
    expect(menuOpenOf(h)).toBe(false);
    h.channel.setMenuOpen(true);
    h.channel.stop();
    expect(menuOpenOf(h)).toBe(false);
    h.channel.start();
    expect(menuOpenOf(h)).toBe(false);
  });

  test("ignored when stopped, editing, or no menu placement", () => {
    const stopped = harness({ layout: MENU_LAYOUT });
    stopped.channel.setMenuOpen(true);
    expect(stopped.lines).toHaveLength(0);
    const noMenu = running(EMPTY_OVERLAY_LAYOUT);
    const before = noMenu.lines.length;
    noMenu.channel.setMenuOpen(true);
    expect(noMenu.lines).toHaveLength(before);
    const editing = running();
    editing.channel.setEditing(true);
    const n = editing.lines.length;
    editing.channel.setMenuOpen(true);
    expect(editing.lines).toHaveLength(n);
  });
});

describe("experiment widget click area", () => {
  const run = (state: ExperimentRunView["state"]) => ({ ...SAMPLE_EXPERIMENT_RUN, state });

  test("takes clicks only while a run is open", () => {
    const h = harness({ experimentClicks: true });
    h.channel.init();
    h.channel.start();
    h.publishRun(run("waiting-setup"));
    expect(h.lines.at(-1)?.experimentActions).toBe(true);
    h.publishRun(run("recording"));
    expect(h.lines).toHaveLength(2);
    h.publishRun(run("ended"));
    expect(h.lines.at(-1)?.experimentActions).toBe(false);
  });

  test("never takes clicks while the actions flag is off", () => {
    const h = harness();
    h.channel.init();
    h.channel.start();
    h.publishRun(run("recording"));
    expect(h.lines).toHaveLength(1);
    expect(h.lines[0].experimentActions).toBe(false);
  });
});

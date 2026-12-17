import { describe, expect, test } from "bun:test";
import { EMPTY_OVERLAY_LAYOUT, type OverlayHostStatus, type OverlayLayoutV1 } from "@raceiq/shared/overlays/layout";
import { createOverlayHostChannel, type OverlayHostChannelDeps } from "../../src/overlays/host-channel";

function harness(overrides: Partial<Pick<OverlayHostChannelDeps, "platform" | "env" | "featureEnabled">> & { remembered?: boolean } = {}) {
  const lines: Record<string, unknown>[] = [];
  const broadcasts: OverlayHostStatus[] = [];
  const listeners = new Set<(l: OverlayLayoutV1) => void>();
  let remembered = overrides.remembered ?? false;
  let hideHotkey = "Alt+1";
  let timer: (() => void) | null = null;
  let timerCancelled = false;
  const channel = createOverlayHostChannel({
    platform: overrides.platform ?? "win32",
    env: overrides.env ?? { RACEIQ_DESKTOP_OVERLAYS: "1" },
    featureEnabled: overrides.featureEnabled ?? true,
    write: (line) => { expect(line.endsWith("\n")).toBe(true); lines.push(JSON.parse(line)); },
    broadcast: (m) => broadcasts.push(m.status),
    setTimer: (fn) => { timer = fn; timerCancelled = false; return () => { timerCancelled = true; timer = null; }; },
    applyTimeoutMs: 10_000,
    gameProcesses: () => ["f1_25"],
    layoutStore: {
      getLayout: () => EMPTY_OVERLAY_LAYOUT,
      onChanged: (l) => { listeners.add(l); return () => listeners.delete(l); },
      getRemembered: () => remembered,
      setRemembered: (r) => { remembered = r; },
      getHideHotkey: () => hideHotkey,
      setHideHotkey: (h) => { hideHotkey = h; },
    },
  });
  return {
    channel, lines, broadcasts, listeners,
    remembered: () => remembered,
    fireTimer: () => timer?.(),
    timerArmed: () => timer !== null && !timerCancelled,
  };
}

const HK = { hideHotkey: "Alt+1", hideHotkeyRegistered: true };

describe("overlay host status", () => {
  test.each([
    [{ platform: "darwin" }, "platform"],
    [{ featureEnabled: false }, "feature-disabled"],
    [{ env: {} }, "no-desktop-host"],
  ] as const)("unsupported %j -> %s", (override, reason) => {
    const h = harness(override);
    expect(h.channel.getStatus()).toEqual({ state: "unsupported", reason, editing: false, ...HK });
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
    expect(h.lines).toEqual([{ type: "raceiq-overlay", protocolVersion: 1, command: "apply", running: true, editing: false, gameProcesses: ["f1_25"], hideHotkey: "Alt+1", layout: EMPTY_OVERLAY_LAYOUT }]);
    expect(h.channel.start().state).toBe("starting");
    expect(h.lines).toHaveLength(1);
    h.channel.handleMessage({ type: "overlay-applied", monitors: [{ id: "m1", width: 1920, height: 1080, primary: true }] });
    expect(h.channel.getStatus()).toEqual({ state: "running", editing: false, ...HK });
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
    expect(harness({ platform: "darwin" }).channel.getStatus()).toMatchObject(HK);
  });

  test("HK2: setHideHotkey persists, broadcasts, re-applies only while active", () => {
    const h = harness();
    expect(h.channel.setHideHotkey("Ctrl+Shift+H")).toEqual({ state: "stopped", editing: false, hideHotkey: "Ctrl+Shift+H", hideHotkeyRegistered: true });
    expect(h.broadcasts.at(-1)?.hideHotkey).toBe("Ctrl+Shift+H");
    expect(h.lines).toHaveLength(0);
    h.channel.start();
    expect(h.lines.at(-1)).toMatchObject({ running: true, hideHotkey: "Ctrl+Shift+H" });
    h.channel.setHideHotkey("Alt+2");
    expect(h.lines).toHaveLength(2);
    expect(h.lines.at(-1)).toMatchObject({ hideHotkey: "Alt+2" });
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

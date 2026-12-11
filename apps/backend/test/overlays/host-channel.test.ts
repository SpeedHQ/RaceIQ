import { describe, expect, test } from "bun:test";
import { EMPTY_OVERLAY_LAYOUT, type OverlayHostStatus, type OverlayLayoutV1 } from "@raceiq/shared/overlays/layout";
import { createOverlayHostChannel, type OverlayHostChannelDeps } from "../../src/overlays/host-channel";
import { classifyStdinLine } from "../../src/runtime/desktop-host";

function harness(overrides: Partial<Pick<OverlayHostChannelDeps, "platform" | "env" | "featureEnabled">> & { remembered?: boolean } = {}) {
  const lines: Record<string, unknown>[] = [];
  const broadcasts: OverlayHostStatus[] = [];
  const bounds: unknown[] = [];
  const listeners = new Set<(l: OverlayLayoutV1) => void>();
  let remembered = overrides.remembered ?? false;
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
    layoutStore: {
      getLayout: () => EMPTY_OVERLAY_LAYOUT,
      updateBounds: (b) => { bounds.push(b); return b.id === "known" ? EMPTY_OVERLAY_LAYOUT : null; },
      onChanged: (l) => { listeners.add(l); return () => listeners.delete(l); },
      getRemembered: () => remembered,
      setRemembered: (r) => { remembered = r; },
    },
  });
  return {
    channel, lines, broadcasts, bounds, listeners,
    remembered: () => remembered,
    fireTimer: () => timer?.(),
    timerArmed: () => timer !== null && !timerCancelled,
  };
}

describe("overlay host status", () => {
  test.each([
    [{ platform: "darwin" }, "platform"],
    [{ featureEnabled: false }, "feature-disabled"],
    [{ env: {} }, "no-desktop-host"],
  ] as const)("unsupported %j -> %s", (override, reason) => {
    const h = harness(override);
    expect(h.channel.getStatus()).toEqual({ state: "unsupported", reason, editing: false });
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
    expect(h.channel.getStatus()).toEqual({ state: "stopped", editing: false });
    expect(h.channel.start()).toEqual({ state: "starting", editing: false });
    expect(h.remembered()).toBe(true);
    expect(h.lines).toEqual([{ type: "raceiq-overlay", protocolVersion: 1, command: "apply", running: true, editing: false, layout: EMPTY_OVERLAY_LAYOUT }]);
    expect(h.channel.start().state).toBe("starting");
    expect(h.lines).toHaveLength(1);
    h.channel.handleMessage({ type: "overlay-applied", monitors: [{ id: "m1", width: 1920, height: 1080, primary: true }] });
    expect(h.channel.getStatus()).toEqual({ state: "running", editing: false });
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
    expect(h.channel.stop()).toEqual({ state: "stopped", editing: false });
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
    expect(h.channel.setEditing(true)).toEqual({ state: "running", editing: true });
    expect(h.lines.at(-1)).toMatchObject({ running: true, editing: true });
    h.channel.handleMessage({ type: "overlay-editing", editing: false });
    expect(h.channel.getStatus().editing).toBe(false);
    expect(h.broadcasts.at(-1)).toEqual({ state: "running", editing: false });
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

  test("overlay-bounds forwards to layout store; bad shapes ignored", () => {
    const h = harness();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-bounds", id: "known", monitor: null, x: 1, y: 2, width: 300, height: 100 });
    h.channel.handleMessage({ type: "overlay-bounds", id: "known", monitor: null, x: "1", y: 2, width: 300, height: 100 });
    expect(h.bounds).toEqual([{ id: "known", monitor: null, x: 1, y: 2, width: 300, height: 100 }]);
  });

  test("overlay-error -> failed/window-error, start retries", () => {
    const h = harness();
    h.channel.start();
    h.channel.handleMessage({ type: "overlay-applied", monitors: [] });
    h.channel.setEditing(true);
    h.channel.handleMessage({ type: "overlay-error", code: "window-error", message: "boom" });
    expect(h.channel.getStatus()).toEqual({ state: "failed", reason: "window-error", editing: false });
    expect(h.channel.start()).toEqual({ state: "starting", editing: false });
  });

  test("apply timeout fails after no overlay-applied", () => {
    const h = harness();
    h.channel.start();
    expect(h.timerArmed()).toBe(true);
    h.fireTimer();
    expect(h.channel.getStatus()).toEqual({ state: "failed", reason: "window-error", editing: false });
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

  test("garbage messages ignored", () => {
    const h = harness();
    h.channel.start();
    for (const m of [null, 3, "x", [], {}, { type: 5 }, { type: "overlay-unknown" }]) h.channel.handleMessage(m);
    expect(h.channel.getStatus().state).toBe("starting");
  });
});

describe("stdin line classification", () => {
  test("shutdown line", () => {
    expect(classifyStdinLine("shutdown")).toEqual({ kind: "shutdown" });
    expect(classifyStdinLine("  shutdown\r")).toEqual({ kind: "shutdown" });
  });
  test("overlay messages pass, others ignored", () => {
    expect(classifyStdinLine('{"type":"overlay-editing","editing":true}')).toEqual({ kind: "overlay", message: { type: "overlay-editing", editing: true } });
    expect(classifyStdinLine('{"type":"other"}')).toBeNull();
    expect(classifyStdinLine("{not json")).toBeNull();
    expect(classifyStdinLine("[1]")).toBeNull();
    expect(classifyStdinLine("")).toBeNull();
  });
});

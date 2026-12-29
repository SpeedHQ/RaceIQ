import { describe, expect, test } from "bun:test";
import { EMPTY_OVERLAY_LAYOUT, type OverlayHostStatus } from "../../contracts/layout";
import { createOverlayHostChannel, type OverlayHostChannelDeps } from "../../server/host-channel";

function harness(overrides: Partial<Pick<OverlayHostChannelDeps, "platform" | "env" | "featureEnabled">> = {}) {
  const lines: Record<string, unknown>[] = [];
  const broadcasts: OverlayHostStatus[] = [];
  const holds: boolean[] = [];
  let hideHotkey = "Alt+1";
  let writable = true;
  const channel = createOverlayHostChannel({
    platform: "win32",
    env: { RACEIQ_DESKTOP_OVERLAYS: "1" },
    featureEnabled: true,
    ...overrides,
    write: (line) => {
      if (!writable) throw new Error("closed pipe");
      lines.push(JSON.parse(line));
    },
    broadcast: (message) => { if (message.type === "overlay-host-status") broadcasts.push(message.status); },
    setTimer: () => () => {},
    applyTimeoutMs: 10_000,
    gameProcesses: () => [],
    games: { running: () => null, onRunningChanged: () => () => {}, lastSeen: () => null, remember: () => {} },
    layouts: { getActive: () => EMPTY_OVERLAY_LAYOUT, onChanged: () => () => {} },
    hostStore: {
      getRemembered: () => false,
      setRemembered: () => {},
      getHideHotkey: () => hideHotkey,
      setHideHotkey: (hotkey) => { hideHotkey = hotkey; },
    },
  });
  const unsubscribe = channel.subscribeTalkKey((held) => holds.push(held));
  return {
    channel, lines, broadcasts, holds, unsubscribe,
    hold: (hotkey: string, held: boolean) => channel.handleMessage({ type: "talk-key", hotkey, held }),
    registered: (hotkey: string, registered: boolean) => channel.handleMessage({ type: "talk-key-registered", hotkey, registered }),
    breakPipe: () => { writable = false; },
  };
}

const record = (hotkey: string | null) => ({ type: "raceiq-talk-key", protocolVersion: 1, hotkey });

describe("talk key", () => {
  test.each([[true], [false]])("delivers press and release with overlays stopped (overlay feature %p)", (featureEnabled) => {
    const h = harness({ featureEnabled });
    h.channel.setTalkKeyWanted("F13");
    expect(h.lines).toEqual([record("F13")]);
    h.registered("F13", true);
    h.hold("F13", true);
    h.hold("F13", false);
    expect(h.holds).toEqual([true, false]);
    expect(h.channel.getStatus()).toMatchObject({ state: featureEnabled ? "stopped" : "unsupported", talkKey: "F13", talkKeyRegistered: true });
  });

  test("repeat presses, unknown keys and malformed messages are ignored", () => {
    const h = harness();
    h.hold("F13", true);
    h.channel.setTalkKeyWanted("F13");
    h.hold("F14", true);
    h.channel.handleMessage({ type: "talk-key", hotkey: "F13", held: "yes" });
    expect(h.holds).toEqual([]);
    h.hold("F13", true);
    h.hold("F13", true);
    h.hold("F13", false);
    h.hold("F13", false);
    expect(h.holds).toEqual([true, false]);
  });

  test("changing or clearing the key releases it and ignores late messages for the old key", () => {
    const h = harness();
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    h.channel.setTalkKeyWanted("F14");
    h.hold("F13", true);
    expect(h.holds).toEqual([true, false]);
    h.hold("F14", true);
    h.channel.setTalkKeyWanted(null);
    h.hold("F14", true);
    expect(h.holds).toEqual([true, false, true, false]);
    expect(h.lines).toEqual([record("F13"), record("F14"), record(null)]);
    expect(h.channel.getStatus().talkKey).toBeNull();
  });

  test("an empty key wants nothing and an unchanged key is not sent again", () => {
    const h = harness();
    h.channel.setTalkKeyWanted("");
    expect(h.lines).toEqual([]);
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    h.channel.setTalkKeyWanted("F13");
    expect(h.lines).toHaveLength(1);
    expect(h.holds).toEqual([true]);
  });

  test("losing the host releases the key and reports no host", () => {
    const h = harness();
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    h.channel.handleHostClosed();
    h.hold("F13", true);
    expect(h.holds).toEqual([true, false]);
    expect(h.broadcasts.at(-1)?.talkKeyRegistered).toBeNull();
    h.channel.setTalkKeyWanted("F14");
    expect(h.lines).toHaveLength(1);
  });

  test("a failed registration releases the key, is broadcast, and is retried on request", () => {
    const h = harness();
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    h.registered("F14", false);
    expect(h.channel.getStatus().talkKeyRegistered).toBe(true);
    h.registered("F13", false);
    expect(h.holds).toEqual([true, false]);
    expect(h.broadcasts.at(-1)).toMatchObject({ talkKey: "F13", talkKeyRegistered: false });
    h.channel.setTalkKeyWanted("F13");
    expect(h.lines).toEqual([record("F13"), record("F13")]);
  });

  test("an unwritable host reports the key unregistered and releases it", () => {
    const h = harness();
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    h.breakPipe();
    h.channel.setTalkKeyWanted("F14");
    expect(h.holds).toEqual([true, false]);
    expect(h.channel.getStatus()).toMatchObject({ talkKey: "F14", talkKeyRegistered: false });
  });

  test.each(["Alt+1", "Ctrl+Shift+O"])("%s conflicts with an overlay hotkey and is never sent", (hotkey) => {
    const h = harness();
    h.channel.setTalkKeyWanted(hotkey);
    expect(h.lines).toEqual([]);
    expect(h.broadcasts.at(-1)).toMatchObject({ talkKey: hotkey, talkKeyRegistered: false });
    h.channel.setTalkKeyWanted(null);
    expect(h.channel.getStatus()).toMatchObject({ talkKey: null, talkKeyRegistered: true });
  });

  test("a hide hotkey change creates and clears a conflict, always dropping the old use first", () => {
    const h = harness();
    h.channel.start();
    h.channel.setTalkKeyWanted("Alt+2");
    h.hold("Alt+2", true);
    h.lines.length = 0;
    h.channel.setHideHotkey("Alt+2");
    expect(h.lines).toMatchObject([record(null), { type: "raceiq-overlay", hideHotkey: "Alt+2" }]);
    expect(h.holds).toEqual([true, false]);
    expect(h.channel.getStatus().talkKeyRegistered).toBe(false);
    h.lines.length = 0;
    h.channel.setHideHotkey("Alt+1");
    expect(h.lines).toMatchObject([{ type: "raceiq-overlay", hideHotkey: "Alt+1" }, record("Alt+2")]);
    expect(h.broadcasts.at(-1)?.talkKeyRegistered).toBe(true);
  });

  test("stopping or failing overlays keeps the key", () => {
    const h = harness();
    h.channel.setTalkKeyWanted("F13");
    h.channel.start();
    h.hold("F13", true);
    h.channel.handleMessage({ type: "overlay-error" });
    h.channel.start();
    h.channel.stop();
    expect(h.holds).toEqual([true]);
    expect(h.lines.filter((line) => line.type === "raceiq-talk-key")).toEqual([record("F13")]);
  });

  test("a listener that asks for another key on release wins", () => {
    const h = harness();
    h.channel.subscribeTalkKey((held) => { if (!held) h.channel.setTalkKeyWanted("F15"); });
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    h.channel.setTalkKeyWanted("F14");
    expect(h.lines.at(-1)).toEqual(record("F15"));
    expect(h.channel.getStatus()).toMatchObject({ talkKey: "F15", talkKeyRegistered: true });
  });

  test.each([[{ platform: "darwin" }], [{ env: {} }]])("without a Windows desktop host (%j) nothing is sent or delivered", (overrides) => {
    const h = harness(overrides);
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    expect(h.lines).toEqual([]);
    expect(h.holds).toEqual([]);
    expect(h.channel.getStatus()).toMatchObject({ talkKey: "F13", talkKeyRegistered: null });
  });

  test("unsubscribed listeners receive nothing", () => {
    const h = harness();
    h.unsubscribe();
    h.channel.setTalkKeyWanted("F13");
    h.hold("F13", true);
    expect(h.holds).toEqual([]);
  });
});

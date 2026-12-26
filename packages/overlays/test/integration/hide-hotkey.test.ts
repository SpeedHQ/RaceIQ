import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { getOverlayHideHotkey } from "../../server/layout-store";
import { overlaysHostRoutes } from "../../server/host-routes";
import { setTalkKeyWanted } from "../../server/host-channel";

function putHotkey(body: unknown) {
  return overlaysHostRoutes.request("http://localhost/api/overlays/host/hide-hotkey", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function diskHotkey(): unknown {
  return JSON.parse(readFileSync(resolve(process.env.DATA_DIR!, "settings.json"), "utf8")).overlayHideHotkey;
}

let broadcasts: Record<string, unknown>[];
let spy: { mockRestore(): void };

beforeEach(() => {
  saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), overlayHideHotkey: "Alt+1" });
  broadcasts = [];
  spy = spyOn(wsManager, "broadcastNotification").mockImplementation((payload: Record<string, unknown>) => {
    broadcasts.push(payload);
  });
});
afterEach(() => {
  spy.mockRestore();
  saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), overlayHideHotkey: "Alt+1" });
});

describe("overlay hide hotkey route", () => {
  test("HK1: status reports the default", async () => {
    const status = await (await overlaysHostRoutes.request("http://localhost/api/overlays/host")).json();
    expect(status).toMatchObject({ hideHotkey: "Alt+1", hideHotkeyRegistered: true });
  });

  test("HK2: valid PUT persists, returns status and broadcasts", async () => {
    const response = await putHotkey({ hotkey: "Ctrl+Shift+H" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ hideHotkey: "Ctrl+Shift+H", hideHotkeyRegistered: true });
    expect(diskHotkey()).toBe("Ctrl+Shift+H");
    expect(getOverlayHideHotkey()).toBe("Ctrl+Shift+H");
    expect(broadcasts).toContainEqual({
      type: "overlay-host-status",
      status: expect.objectContaining({ hideHotkey: "Ctrl+Shift+H" }),
    });
  });

  test.each(["Shift+Alt+1", "1", "Alt+Enter", "Ctrl+Shift+O"])("HK2: %s is rejected and the stored value stays", async (hotkey) => {
    const response = await putHotkey({ hotkey });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid-hotkey" });
    expect(getOverlayHideHotkey()).toBe("Alt+1");
    expect(broadcasts).toHaveLength(0);
  });

  test("non-string body is rejected", async () => {
    expect((await putHotkey({ hotkey: 5 })).status).toBe(400);
    expect((await putHotkey({})).status).toBe(400);
  });
});

describe("talk key status", () => {
  afterEach(() => setTalkKeyWanted(null));

  test("the host route reports the wanted key and that no desktop host is attached", async () => {
    const status = async () => (await overlaysHostRoutes.request("http://localhost/api/overlays/host")).json();
    expect(await status()).toMatchObject({ talkKey: null, talkKeyRegistered: null });
    setTalkKeyWanted("F13");
    expect(await status()).toMatchObject({ talkKey: "F13", talkKeyRegistered: null });
    expect(broadcasts.at(-1)).toMatchObject({ type: "overlay-host-status", status: { talkKey: "F13" } });
  });
});

describe("overlay menu route", () => {
  const post = (body: unknown) => overlaysHostRoutes.request("http://localhost/api/overlays/menu", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  test("B2: valid body -> 204", async () => {
    expect((await post({ open: true })).status).toBe(204);
    expect((await post({ open: false })).status).toBe(204);
  });

  test("B3: bad body -> 400", async () => {
    for (const body of [{}, { open: "yes" }, { open: 1 }, []]) expect((await post(body)).status).toBe(400);
  });
});

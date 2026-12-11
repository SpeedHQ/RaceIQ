import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import type { OverlayLayoutV1, OverlayPlacement } from "@raceiq/shared/overlays/layout";
import { getOverlayLayout, updateOverlayPlacementBounds } from "../../src/overlays/layout-store";
import { createSettingsRoutes } from "@raceiq/settings/server";
import { overlaysLayoutRoutes } from "../../src/routes/overlays-layout-routes";

const ID_A = "6b0f6a0e-6b1a-4a5e-9d57-5b0d9d3f0a11";
const ID_B = "0f4a8d2c-1e7b-4c35-8c3e-3f6f6a2b9d22";

function placement(id: string, overrides: Partial<OverlayPlacement> = {}): OverlayPlacement {
  return { id, widget: "timing", enabled: true, monitor: null, x: 10, y: 20, width: 640, height: 120, opacity: 1, ...overrides };
}
function layout(placements: OverlayPlacement[], unit: "metric" | "imperial" = "metric"): OverlayLayoutV1 {
  return { version: 1, unit, placements };
}
function putLayout(body: unknown) {
  return overlaysLayoutRoutes.request("http://localhost/api/overlays/layout", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function setRawLayout(value: unknown) {
  saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), overlayLayout: value });
}
function diskLayout(): unknown {
  const dataDir = process.env.DATA_DIR!;
  return JSON.parse(readFileSync(resolve(dataDir, "settings.json"), "utf8")).overlayLayout;
}

let broadcasts: Record<string, unknown>[];
let spy: { mockRestore(): void };

beforeEach(() => {
  setRawLayout(null);
  broadcasts = [];
  spy = spyOn(wsManager, "broadcastNotification").mockImplementation((payload: Record<string, unknown>) => {
    broadcasts.push(payload);
  });
});
afterEach(() => {
  spy.mockRestore();
  setRawLayout(null);
});

describe("overlay layout routes", () => {
  test("nothing saved returns the empty default", async () => {
    const response = await overlaysLayoutRoutes.request("http://localhost/api/overlays/layout");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: 1, unit: "metric", placements: [] });
  });

  test("valid PUT persists, returns the stored layout and broadcasts once", async () => {
    const body = layout([placement(ID_A), placement(ID_B, { widget: "fuel", opacity: 0.5 })], "imperial");
    const response = await putLayout(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(body);
    expect(broadcasts).toEqual([{ type: "overlay-layout-updated" }]);
    expect(diskLayout()).toEqual(body);
    expect(getOverlayLayout()).toEqual(body);
    const reread = await overlaysLayoutRoutes.request("http://localhost/api/overlays/layout");
    expect(await reread.json()).toEqual(body);
  });

  test("second PUT replaces the whole layout (last write wins)", async () => {
    await putLayout(layout([placement(ID_A)]));
    const second = layout([placement(ID_B, { widget: "flags" })]);
    expect(await (await putLayout(second)).json()).toEqual(second);
    expect(getOverlayLayout()).toEqual(second);
    expect(broadcasts).toHaveLength(2);
  });

  const invalid: Record<string, unknown> = {
    "not an object": "nope",
    "wrong version": { version: 2, unit: "metric", placements: [] },
    "bad unit": { version: 1, unit: "furlongs", placements: [] },
    "unknown widget": layout([placement(ID_A, { widget: "bogus" as never })]),
    "duplicate ids": layout([placement(ID_A), placement(ID_A, { widget: "fuel" })]),
    "width out of range": layout([placement(ID_A, { width: 79 })]),
    "height out of range": layout([placement(ID_A, { height: 2161 })]),
    "fractional x": layout([placement(ID_A, { x: 1.5 })]),
    "opacity below range": layout([placement(ID_A, { opacity: 0.1 })]),
    "too many placements": layout(Array.from({ length: 25 }, (_, i) => placement(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`))),
  };
  for (const [name, body] of Object.entries(invalid)) {
    test(`rejects ${name} and stores nothing`, async () => {
      const before = layout([placement(ID_B)]);
      expect((await putLayout(before)).status).toBe(200);
      broadcasts.length = 0;
      const response = await putLayout(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid-layout" });
      expect(getOverlayLayout()).toEqual(before);
      expect(diskLayout()).toEqual(before);
      expect(broadcasts).toEqual([]);
    });
  }

  test("malformed JSON body is rejected", async () => {
    const response = await overlaysLayoutRoutes.request("http://localhost/api/overlays/layout", { method: "PUT", body: "{" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid-layout" });
  });
});

describe("overlay layout store", () => {
  test("unknown widget placements are dropped on read without rewriting the file", () => {
    const raw = { version: 1, unit: "imperial", placements: [placement(ID_A), { ...placement(ID_B), widget: "from-the-future" }] };
    setRawLayout(raw);
    expect(getOverlayLayout()).toEqual(layout([placement(ID_A)], "imperial"));
    expect(diskLayout()).toEqual(raw);
    expect(broadcasts).toEqual([]);
  });

  test("updateOverlayPlacementBounds changes one placement and broadcasts once", async () => {
    await putLayout(layout([placement(ID_A), placement(ID_B, { x: 5, y: 6 })]));
    broadcasts.length = 0;
    const updated = updateOverlayPlacementBounds({ id: ID_A, monitor: "mon-2", x: 100, y: 200, width: 500, height: 150 });
    expect(updated).toEqual(layout([placement(ID_A, { monitor: "mon-2", x: 100, y: 200, width: 500, height: 150 }), placement(ID_B, { x: 5, y: 6 })]));
    expect(getOverlayLayout()).toEqual(updated!);
    expect(broadcasts).toEqual([{ type: "overlay-layout-updated" }]);
  });

  test("updateOverlayPlacementBounds returns null for unknown id or invalid bounds", async () => {
    const before = layout([placement(ID_A)]);
    await putLayout(before);
    broadcasts.length = 0;
    expect(updateOverlayPlacementBounds({ id: ID_B, monitor: null, x: 0, y: 0, width: 300, height: 100 })).toBeNull();
    expect(updateOverlayPlacementBounds({ id: ID_A, monitor: null, x: 0, y: 0, width: 10, height: 100 })).toBeNull();
    expect(getOverlayLayout()).toEqual(before);
    expect(broadcasts).toEqual([]);
  });
});

describe("generic settings write path", () => {
  test("PUT /api/settings cannot change the overlay layout or host flag", async () => {
    const stored = layout([placement(ID_A)]);
    await putLayout(stored);
    const settingsRoutes = createSettingsRoutes({
      udpListener: { receiving: false, packetsPerSec: 0, droppedPackets: 0, port: 5301, async restart() {} },
      chatGptAccounts: null,
      isTrustedLocalRequest: () => true,
      hasDirectLocalAiAccess: () => true,
    });
    const response = await settingsRoutes.request("http://localhost/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ overlayLayout: layout([placement(ID_B, { widget: "fuel" })]), overlayHostRunning: true }),
    });
    expect(response.status).toBeLessThan(500);
    expect(getOverlayLayout()).toEqual(stored);
    expect(diskLayout()).toEqual(stored);
    expect(loadSettings({ syncLaunchOnLogin: false }).overlayHostRunning).toBe(false);
  });
});

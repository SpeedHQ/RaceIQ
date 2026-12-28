import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import type { OverlayLayoutV1, OverlayPlacement } from "../../contracts/layout";
import { MAX_OVERLAY_PRESETS_PER_GAME } from "../../contracts/presets";
import { createSettingsRoutes } from "@raceiq/settings/server";
import { overlaysPresetsRoutes } from "../../server/presets-routes";

const GAME_A = "f1-2025";
const GAME_B = "acc";
const ID_A = "6b0f6a0e-6b1a-4a5e-9d57-5b0d9d3f0a11";
const ID_B = "0f4a8d2c-1e7b-4c35-8c3e-3f6f6a2b9d22";
const BASE = "http://localhost/api/overlays/presets";

function placement(id: string, overrides: Partial<OverlayPlacement> = {}): OverlayPlacement {
  return { id, widget: "timing", enabled: true, monitor: null, x: 10, y: 20, width: 640, height: 120, opacity: 1, ...overrides };
}
function layout(placements: OverlayPlacement[] = []): OverlayLayoutV1 {
  return { version: 1, unit: "metric", placements };
}
function uuid(i: number): string {
  return `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
}
function headers(gameId: string | undefined): Record<string, string> {
  return gameId ? { "Content-Type": "application/json", "X-Game-Id": gameId } : { "Content-Type": "application/json" };
}
function list(gameId: string | undefined) {
  return overlaysPresetsRoutes.request(BASE, { headers: headers(gameId) });
}
function put(gameId: string | undefined, id: string, body: unknown) {
  return overlaysPresetsRoutes.request(`${BASE}/${id}`, { method: "PUT", headers: headers(gameId), body: JSON.stringify(body) });
}
function del(gameId: string | undefined, id: string) {
  return overlaysPresetsRoutes.request(`${BASE}/${id}`, { method: "DELETE", headers: headers(gameId) });
}
function setRaw(value: unknown) {
  saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), overlayPresets: value });
}
function disk(): unknown {
  return JSON.parse(readFileSync(resolve(process.env.DATA_DIR!, "settings.json"), "utf8")).overlayPresets;
}
async function names(gameId: string): Promise<string[]> {
  const body = (await (await list(gameId)).json()) as { presets: { name: string }[] };
  return body.presets.map((p) => p.name);
}

let broadcasts: Record<string, unknown>[];
let spy: { mockRestore(): void };

beforeEach(() => {
  setRaw(null);
  broadcasts = [];
  spy = spyOn(wsManager, "broadcastNotification").mockImplementation((payload: Record<string, unknown>) => {
    broadcasts.push(payload);
  });
});
afterEach(() => {
  spy.mockRestore();
  setRaw(null);
});

describe("overlay preset routes", () => {
  test("create + list round trip, sorted by name", async () => {
    const race = await put(GAME_A, ID_A, { name: "Race", layout: layout([placement(ID_A)]) });
    expect(race.status).toBe(200);
    const saved = (await race.json()) as { id: string; gameId: string; name: string; updatedAt: string };
    expect(saved).toMatchObject({ id: ID_A, gameId: GAME_A, name: "Race" });
    expect(Number.isFinite(Date.parse(saved.updatedAt))).toBe(true);
    await put(GAME_A, ID_B, { name: "practice", layout: layout() });
    const response = await list(GAME_A);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { presets: { id: string; name: string; layout: OverlayLayoutV1 }[] };
    expect(body.presets.map((p) => p.name)).toEqual(["practice", "Race"]);
    expect(body.presets[1]!.layout).toEqual(layout([placement(ID_A)]));
    expect(broadcasts).toEqual([{ type: "overlay-presets-updated" }, { type: "overlay-presets-updated" }]);
  });

  test("presets are isolated per game", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    await put(GAME_B, ID_B, { name: "Race", layout: layout() });
    expect(await names(GAME_A)).toEqual(["Race"]);
    expect(await names(GAME_B)).toEqual(["Race"]);
    const a = (await (await list(GAME_A)).json()) as { presets: { id: string }[] };
    expect(a.presets.map((p) => p.id)).toEqual([ID_A]);
  });

  test("overwrite keeps id, updates name and layout", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    const next = layout([placement(ID_B, { widget: "fuel" })]);
    const response = await put(GAME_A, ID_A, { name: "Race 2", layout: next });
    expect(response.status).toBe(200);
    const body = (await (await list(GAME_A)).json()) as { presets: { id: string; name: string; layout: OverlayLayoutV1 }[] };
    expect(body.presets).toHaveLength(1);
    expect(body.presets[0]).toMatchObject({ id: ID_A, name: "Race 2", layout: next });
  });

  test("overwrite under its own name is not a duplicate", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    expect((await put(GAME_A, ID_A, { name: "race", layout: layout() })).status).toBe(200);
  });

  test("duplicate name returns 409 and stores nothing", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    const before = disk();
    broadcasts.length = 0;
    const response = await put(GAME_A, ID_B, { name: " race ", layout: layout() });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "duplicate-name" });
    expect(disk()).toEqual(before);
    expect(broadcasts).toEqual([]);
  });

  test("same name in another game is allowed", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    expect((await put(GAME_B, ID_B, { name: "Race", layout: layout() })).status).toBe(200);
  });

  test("17th create returns 409 preset-limit; overwrite at the limit works", async () => {
    for (let i = 0; i < MAX_OVERLAY_PRESETS_PER_GAME; i++) {
      expect((await put(GAME_A, uuid(i), { name: `Preset ${i}`, layout: layout() })).status).toBe(200);
    }
    const before = disk();
    broadcasts.length = 0;
    const response = await put(GAME_A, uuid(99), { name: "One too many", layout: layout() });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "preset-limit" });
    expect(disk()).toEqual(before);
    expect(broadcasts).toEqual([]);
    expect((await put(GAME_A, uuid(3), { name: "Renamed", layout: layout() })).status).toBe(200);
    expect(await names(GAME_A)).toHaveLength(MAX_OVERLAY_PRESETS_PER_GAME);
    expect((await put(GAME_B, uuid(98), { name: "Other game", layout: layout() })).status).toBe(200);
  });

  // E5 (PW5): wrong reference value, or a reference on a non-marker widget, is rejected.
  test("E5 valid reference on a marker widget is stored", async () => {
    const response = await put(GAME_A, ID_A, { name: "Race", layout: layout([placement(ID_A, { widget: "brakepoints", reference: "session-best" })]) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ layout: { placements: [{ reference: "session-best" }] } });
  });

  const invalid: Record<string, unknown> = {
    "E5 unknown reference value": { name: "Race", layout: layout([placement(ID_A, { widget: "throttlepoints", reference: "fastest" as never })]) },
    "E5 reference on a non-marker widget": { name: "Race", layout: layout([placement(ID_A, { widget: "delta", reference: "last" })]) },
    "not an object": "nope",
    "missing name": { layout: layout() },
    "blank name": { name: "   ", layout: layout() },
    "name too long": { name: "x".repeat(41), layout: layout() },
    "missing layout": { name: "Race" },
    "invalid layout": { name: "Race", layout: { version: 2, unit: "metric", placements: [] } },
  };
  for (const [label, body] of Object.entries(invalid)) {
    test(`rejects ${label} with 400 invalid-preset and stores nothing`, async () => {
      await put(GAME_A, ID_A, { name: "Race", layout: layout() });
      const before = disk();
      broadcasts.length = 0;
      const response = await put(GAME_A, ID_B, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid-preset" });
      expect(disk()).toEqual(before);
      expect(broadcasts).toEqual([]);
    });
  }

  test("malformed JSON body is rejected", async () => {
    const response = await overlaysPresetsRoutes.request(`${BASE}/${ID_A}`, { method: "PUT", headers: headers(GAME_A), body: "{" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid-preset" });
  });

  test("missing or invalid X-Game-Id returns 400 invalid-game on every operation", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    const before = disk();
    broadcasts.length = 0;
    for (const gameId of [undefined, "not-a-game"]) {
      for (const response of [await list(gameId), await put(gameId, ID_B, { name: "X", layout: layout() }), await del(gameId, ID_A)]) {
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid-game" });
      }
    }
    expect(disk()).toEqual(before);
    expect(broadcasts).toEqual([]);
  });

  test("id owned by another game returns 404 on PUT and DELETE and stores nothing", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    const before = disk();
    broadcasts.length = 0;
    const putResponse = await put(GAME_B, ID_A, { name: "Hijack", layout: layout() });
    expect(putResponse.status).toBe(404);
    expect(await putResponse.json()).toEqual({ error: "not-found" });
    const delResponse = await del(GAME_B, ID_A);
    expect(delResponse.status).toBe(404);
    expect(await delResponse.json()).toEqual({ error: "not-found" });
    expect(disk()).toEqual(before);
    expect(broadcasts).toEqual([]);
  });

  test("DELETE returns 204 once, then 404; broadcasts once", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    await put(GAME_A, ID_B, { name: "Practice", layout: layout() });
    broadcasts.length = 0;
    const first = await del(GAME_A, ID_A);
    expect(first.status).toBe(204);
    expect(await first.text()).toBe("");
    expect(broadcasts).toEqual([{ type: "overlay-presets-updated" }]);
    expect(await names(GAME_A)).toEqual(["Practice"]);
    const second = await del(GAME_A, ID_A);
    expect(second.status).toBe(404);
    expect(await second.json()).toEqual({ error: "not-found" });
    expect(broadcasts).toHaveLength(1);
  });

  test("DELETE keeps other games' presets", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    await put(GAME_B, ID_B, { name: "Race", layout: layout() });
    await del(GAME_A, ID_A);
    expect(await names(GAME_B)).toEqual(["Race"]);
  });

  test("corrupt stored entries are dropped on GET without rewriting the file", async () => {
    const good = { id: ID_A, gameId: GAME_A, name: "Race", layout: layout(), updatedAt: "2026-12-13T10:00:00.000Z" };
    const raw = [good, { id: ID_B, gameId: GAME_A, name: "", layout: layout(), updatedAt: "2026-12-13T10:00:00.000Z" }, "junk", null, { ...good, id: uuid(5), updatedAt: "nope" }];
    setRaw(raw);
    const response = await list(GAME_A);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { presets: { id: string }[] };
    expect(body.presets.map((p) => p.id)).toEqual([ID_A]);
    expect(disk()).toEqual(raw);
    expect(broadcasts).toEqual([]);
  });
});

describe("generic settings write path", () => {
  test("PUT /api/settings cannot change overlayPresets", async () => {
    await put(GAME_A, ID_A, { name: "Race", layout: layout() });
    const stored = disk();
    const settingsRoutes = createSettingsRoutes({
      udpListener: { receiving: false, packetsPerSec: 0, droppedPackets: 0, port: 5301, async restart() {} },
      chatGptAccounts: null,
      isTrustedLocalRequest: () => true,
      hasDirectLocalAiAccess: () => true,
      checkAutomaticLiveEngineerVoicePackUpdate: async () => undefined,
    });
    const response = await settingsRoutes.request("http://localhost/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ overlayPresets: [] }),
    });
    expect(response.status).toBeLessThan(500);
    expect(disk()).toEqual(stored);
    expect(await names(GAME_A)).toEqual(["Race"]);
  });
});

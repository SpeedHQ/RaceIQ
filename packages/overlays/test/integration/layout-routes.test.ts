import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setMirroredRunningGame } from "@raceiq/backend-core/games/running-game";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { loadSettings, saveSettings, type AppSettings } from "@raceiq/runtime-config/settings";
import { createSettingsRoutes } from "@raceiq/settings/server";
import type { GameId } from "@raceiq/shared/games/ids";
import { getAllGames, getGame } from "@raceiq/shared/games/registry";
import { carriedOverLayoutId, type ActiveOverlayLayout } from "../../contracts/active-layout";
import type { OverlayLayoutV1, OverlayPlacement } from "../../contracts/layout";
import { starterPresetLayout } from "../../contracts/overlay-starter-presets";
import { MAX_OVERLAY_PRESETS_PER_GAME, type OverlayPresetV1 } from "../../contracts/presets";
import { startOverlayHostChannel } from "../../server/host-channel";
import { overlaysHostRoutes } from "../../server/host-routes";
import { overlaysLayoutRoutes } from "../../server/layout-routes";
import { overlaysPresetsRoutes } from "../../server/presets-routes";

const GAME_A = "acc";
const GAME_B = "f1-2025";
const ID_A = "6b0f6a0e-6b1a-4a5e-9d57-5b0d9d3f0a11";
const ID_B = "0f4a8d2c-1e7b-4c35-8c3e-3f6f6a2b9d22";
const BASE = "http://localhost/api/overlays";
const SCREEN = { width: 1920, height: 1080 };
const SETTINGS_PATH = resolve(process.env.DATA_DIR!, "settings.json");
const LAYOUT_UPDATED = { type: "overlay-layout-updated" };
const UNTOUCHED = { unit: "metric", overlayLayout: null, overlayPresets: null, overlayActiveLayouts: null, overlayLastGameId: null } as const;

function layout(id = ID_A, overrides: Partial<OverlayPlacement> = {}): OverlayLayoutV1 {
  return { version: 1, unit: "metric", placements: [{ id, widget: "timing", enabled: true, monitor: null, x: 10, y: 20, width: 640, height: 120, opacity: 1, ...overrides }] };
}
function headers(gameId: string | undefined): Record<string, string> {
  return { "Content-Type": "application/json", ...(gameId ? { "X-Game-Id": gameId } : {}) };
}
function getActive(gameId?: string) {
  return overlaysLayoutRoutes.request(`${BASE}/active-layout`, { headers: headers(gameId) });
}
async function active(gameId: GameId): Promise<ActiveOverlayLayout> {
  return (await (await getActive(gameId)).json()) as ActiveOverlayLayout;
}
function select(gameId: string | undefined, body: unknown) {
  return overlaysLayoutRoutes.request(`${BASE}/active-layout`, { method: "PUT", headers: headers(gameId), body: typeof body === "string" ? body : JSON.stringify(body) });
}
function savePreset(gameId: GameId, id: string, name: string, saved: OverlayLayoutV1) {
  return overlaysPresetsRoutes.request(`${BASE}/presets/${id}`, { method: "PUT", headers: headers(gameId), body: JSON.stringify({ name, layout: saved }) });
}
function deletePreset(gameId: GameId, id: string) {
  return overlaysPresetsRoutes.request(`${BASE}/presets/${id}`, { method: "DELETE", headers: headers(gameId) });
}
async function presets(gameId: GameId): Promise<OverlayPresetV1[]> {
  const response = await overlaysPresetsRoutes.request(`${BASE}/presets`, { headers: headers(gameId) });
  return ((await response.json()) as { presets: OverlayPresetV1[] }).presets;
}
async function displayed(): Promise<unknown> {
  return (await overlaysLayoutRoutes.request(`${BASE}/displayed-layout`)).json();
}
function store(patch: Partial<AppSettings>): void {
  saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), ...patch });
}
function disk(): Record<string, unknown> {
  return JSON.parse(readFileSync(SETTINGS_PATH, "utf8")) as Record<string, unknown>;
}
function raceStarter(gameId: GameId, unit: "metric" | "imperial" = "metric"): ActiveOverlayLayout {
  return { gameId, selection: "starter:race", layout: starterPresetLayout("race", gameId, unit, SCREEN) };
}

let broadcasts: Record<string, unknown>[];
let spy: { mockRestore(): void };

beforeAll(() => {
  initGameAdapters();
  for (const gameId of [GAME_A, GAME_B] as const) registerServerGame(getGame(gameId) as ServerGameAdapter);
  startOverlayHostChannel();
});
beforeEach(() => {
  store(UNTOUCHED);
  broadcasts = [];
  spy = spyOn(wsManager, "broadcastNotification").mockImplementation((payload: Record<string, unknown>) => {
    broadcasts.push(payload);
  });
});
afterEach(() => {
  setMirroredRunningGame(null);
  spy.mockRestore();
});
afterAll(() => store(UNTOUCHED));

describe("active layout", () => {
  test("AL1: every game starts with its Race starter in the driver's unit", async () => {
    store({ unit: "imperial" });
    for (const { id } of getAllGames()) expect(await active(id)).toEqual(raceStarter(id, "imperial"));
  });

  test("AL1: unusable stored selections fall back to the Race starter", async () => {
    store({ overlayActiveLayouts: { [GAME_A]: 5, [GAME_B]: "starter:practice" } });
    expect(await active(GAME_A)).toEqual(raceStarter(GAME_A));
    expect((await active(GAME_B)).selection).toBe("starter:practice");
    store({ overlayActiveLayouts: "junk" });
    expect(await active(GAME_B)).toEqual(raceStarter(GAME_B));
  });

  test("changing the driver's unit updates starter layouts", () => {
    store({ unit: "imperial" });
    expect(broadcasts).toEqual([LAYOUT_UPDATED]);
  });

  test("AL2: a choice is stored for one game only and repeating it changes nothing", async () => {
    const response = await select(GAME_A, { selection: "starter:practice" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ gameId: GAME_A, selection: "starter:practice", layout: starterPresetLayout("practice", GAME_A, "metric", SCREEN) });
    expect(disk().overlayActiveLayouts).toEqual({ [GAME_A]: "starter:practice" });
    expect((await active(GAME_B)).selection).toBe("starter:race");
    expect(broadcasts).toEqual([LAYOUT_UPDATED]);
    expect((await select(GAME_A, { selection: "starter:practice" })).status).toBe(200);
    expect(broadcasts).toHaveLength(1);
  });

  test("saving the active layout notifies; saving another layout does not", async () => {
    await savePreset(GAME_A, ID_A, "Race", layout());
    await select(GAME_A, { selection: ID_A });
    broadcasts.length = 0;
    await savePreset(GAME_A, ID_B, "Practice", layout(ID_B));
    expect(broadcasts).not.toContainEqual(LAYOUT_UPDATED);
    const edited = layout(ID_A, { x: 300 });
    await savePreset(GAME_A, ID_A, "Race", edited);
    expect(broadcasts.filter((message) => message.type === LAYOUT_UPDATED.type)).toHaveLength(1);
    expect(await active(GAME_A)).toEqual({ gameId: GAME_A, selection: ID_A, layout: edited });
  });

  test("AL5: deleting the active layout activates the Race starter, also after its id is saved again", async () => {
    await savePreset(GAME_A, ID_A, "Race", layout());
    await select(GAME_A, { selection: ID_A });
    broadcasts.length = 0;
    expect((await deletePreset(GAME_A, ID_A)).status).toBe(204);
    expect(broadcasts).toContainEqual(LAYOUT_UPDATED);
    expect(await active(GAME_A)).toEqual(raceStarter(GAME_A));
    await savePreset(GAME_A, ID_A, "Race", layout());
    expect(await active(GAME_A)).toEqual(raceStarter(GAME_A));
  });

  test("AL5: a stored selection whose layout is gone falls back to the Race starter", async () => {
    store({ overlayActiveLayouts: { [GAME_A]: ID_A } });
    expect(await active(GAME_A)).toEqual(raceStarter(GAME_A));
  });

  test("AL9: a missing or unknown game answers invalid-game and stores nothing", async () => {
    await active(GAME_A);
    const before = disk();
    for (const gameId of [undefined, "not-a-game"]) {
      for (const response of [await getActive(gameId), await select(gameId, { selection: "starter:practice" })]) {
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid-game" });
      }
    }
    expect(disk()).toEqual(before);
    expect(broadcasts).toEqual([]);
  });

  test.each([["malformed JSON", "{"], ["no selection", {}], ["an empty selection", { selection: "" }], ["a non-string selection", { selection: 3 }]])(
    "AL9: %s answers invalid-selection and stores nothing",
    async (_name, body) => {
      await active(GAME_A);
      const before = disk();
      const response = await select(GAME_A, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid-selection" });
      expect(disk()).toEqual(before);
      expect(broadcasts).toEqual([]);
    },
  );

  test("AL9: another game's layout and an unknown layout answer not-found and store nothing", async () => {
    await savePreset(GAME_B, ID_B, "Race", layout());
    const before = disk();
    broadcasts.length = 0;
    for (const selection of [ID_B, ID_A, "starter:unknown"]) {
      const response = await select(GAME_A, { selection });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not-found" });
    }
    expect(disk()).toEqual(before);
    expect(broadcasts).toEqual([]);
  });
});

describe("carry-over of the single layout", () => {
  test("AL4: becomes active in every game, once, and stays as a backup", async () => {
    const single = layout();
    store({ overlayLayout: single });
    for (const { id: gameId } of getAllGames()) {
      expect(await active(gameId)).toEqual({ gameId, selection: carriedOverLayoutId(gameId), layout: single });
      expect((await presets(gameId)).map((preset) => preset.name)).toEqual(["My layout"]);
    }
    expect(disk().overlayLayout).toEqual(single);

    await deletePreset(GAME_A, carriedOverLayoutId(GAME_A));
    expect(await active(GAME_A)).toEqual(raceStarter(GAME_A));
    expect(await presets(GAME_A)).toEqual([]);
  });

  test("AL4: listing saved layouts first includes the carried-over layout", async () => {
    store({ overlayLayout: layout() });
    expect((await presets(GAME_A)).map((preset) => preset.id)).toEqual([carriedOverLayoutId(GAME_A)]);
  });

  test("AL4: works past the layout limit and numbers a taken name", async () => {
    const updatedAt = "2026-12-13T10:00:00.000Z";
    const names = ["my layout", "My layout 2", ...Array.from({ length: MAX_OVERLAY_PRESETS_PER_GAME - 2 }, (_, i) => `Layout ${i}`)];
    store({ overlayLayout: layout(), overlayPresets: names.map((name, i) => ({ id: `saved-${i}`, gameId: GAME_A, name, layout: layout(), updatedAt })) });
    expect((await active(GAME_A)).selection).toBe(carriedOverLayoutId(GAME_A));
    const saved = await presets(GAME_A);
    expect(saved).toHaveLength(MAX_OVERLAY_PRESETS_PER_GAME + 1);
    expect(saved.find((preset) => preset.id === carriedOverLayoutId(GAME_A))?.name).toBe("My layout 3");
  });

  test("AL4: running again after an older version dropped the selections adds no copy", async () => {
    store({ overlayLayout: layout() });
    await active(GAME_A);
    store({ overlayActiveLayouts: null });
    expect((await active(GAME_A)).selection).toBe(carriedOverLayoutId(GAME_A));
    expect(await presets(GAME_A)).toHaveLength(1);
  });

  test("AL4: a carry-over that cannot be written still answers, and is saved by a later read", async () => {
    store({ overlayLayout: layout() });
    const blockedWrite = `${SETTINGS_PATH}.tmp`;
    const logged = spyOn(console, "error").mockImplementation(() => {});
    mkdirSync(blockedWrite);
    try {
      expect((await active(GAME_A)).selection).toBe(carriedOverLayoutId(GAME_A));
      expect(disk().overlayActiveLayouts).toBeNull();
    } finally {
      rmdirSync(blockedWrite);
      logged.mockRestore();
    }
    await active(GAME_A);
    expect(disk().overlayActiveLayouts).toMatchObject({ [GAME_A]: carriedOverLayoutId(GAME_A) });
  });

  test("AL4: without a layout nothing is created and it does not run later", async () => {
    await active(GAME_A);
    expect(disk()).toMatchObject({ overlayActiveLayouts: {}, overlayPresets: null });
    store({ overlayLayout: layout() });
    expect(await active(GAME_A)).toEqual(raceStarter(GAME_A));
  });

  test("an unreadable settings file is left alone", async () => {
    const original = readFileSync(SETTINGS_PATH, "utf8");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      writeFileSync(SETTINGS_PATH, "{ broken");
      expect((await getActive(GAME_A)).status).toBe(200);
      setMirroredRunningGame(GAME_A);
      expect(readFileSync(SETTINGS_PATH, "utf8")).toBe("{ broken");
    } finally {
      errors.mockRestore();
      writeFileSync(SETTINGS_PATH, original);
    }
  });
});

describe("displayed layout", () => {
  test("AL6: nothing until a game was seen, then the running game, then the last one", async () => {
    expect(await displayed()).toEqual({ gameId: null, selection: null, layout: null });
    await select(GAME_B, { selection: "starter:practice" });
    broadcasts.length = 0;

    setMirroredRunningGame(GAME_B);
    expect(await displayed()).toMatchObject({ gameId: GAME_B, selection: "starter:practice" });
    setMirroredRunningGame(GAME_A);
    expect(await displayed()).toEqual(raceStarter(GAME_A));
    expect(broadcasts).toEqual([LAYOUT_UPDATED, LAYOUT_UPDATED]);

    setMirroredRunningGame(null);
    expect(await displayed()).toEqual(raceStarter(GAME_A));
    expect(broadcasts).toHaveLength(2);
    expect(disk().overlayLastGameId).toBe(GAME_A);
  });

  test("AL6: an unknown stored last game counts as none", async () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ ...disk(), overlayLastGameId: "not-a-game" }));
    expect(await displayed()).toEqual({ gameId: null, selection: null, layout: null });
  });

  test("editing an unknown game is rejected", async () => {
    const response = await overlaysHostRoutes.request(`${BASE}/host/editing`, { method: "POST", headers: headers(undefined), body: JSON.stringify({ editing: true, gameId: "not-a-game" }) });
    expect(response.status).toBe(400);
  });
});

test("PUT /api/settings cannot change overlay layouts, selections, the last game or the host flag", async () => {
  await select(GAME_A, { selection: "starter:practice" });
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
    body: JSON.stringify({ overlayLayout: layout(), overlayActiveLayouts: null, overlayLastGameId: GAME_B, overlayHostRunning: true }),
  });
  expect(response.status).toBe(200);
  for (const key of ["overlayLayout", "overlayActiveLayouts", "overlayLastGameId", "overlayHostRunning"]) expect(disk()[key]).toEqual(stored[key]);
});

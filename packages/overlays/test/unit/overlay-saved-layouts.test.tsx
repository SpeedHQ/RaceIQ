import { waitFor } from "@raceiq/test-dom";
import { beforeEach, describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { OverlayApi, layoutOf, placement, savedLayout } from "../support/overlay-api";
import { openGameOverlay } from "../support/game-overlay-page";

initGameAdapters();

const GAME_A = "acc";
const GAME_B = "f1-2025";
let api: OverlayApi;

beforeEach(() => { api = OverlayApi.install(); });

async function saveCopyAs(page: Awaited<ReturnType<typeof openGameOverlay>>, name: string) {
  await page.press("Save as…");
  await page.user.keyboard(name);
  await page.press("Save copy");
}

describe("saved overlay layouts", () => {
  test("each copy keeps its own widgets and the picked one becomes the game's layout", async () => {
    const race = layoutOf(placement("delta"), placement("fuel", 10, 10), placement("flags", 20, 20));
    api.activate(GAME_A, "Test layout", race);
    const page = await openGameOverlay();
    await saveCopyAs(page, "Race");
    await waitFor(() => expect(page.shown()).toBe("Race"));

    await page.press("Select: Fuel");
    await page.press("Remove: Fuel");
    await saveCopyAs(page, "Practice");
    await waitFor(() => expect(page.shown()).toBe("Practice"));
    expect(page.rows()).toEqual(["Delta", "Flags"]);
    expect(page.unsaved()).toBe(false);
    expect(api.names(GAME_A)).toEqual(["Practice", "Race", "Test layout"]);

    await page.pickLayout("Race");
    expect(page.rows()).toHaveLength(3);
    await page.press(/^Use for /);
    await waitFor(() => expect(page.shown()).toBe("Race · Active"));
    expect(api.active(GAME_A).layout).toEqual(race);
  });

  test("a layout is listed only for the game it was saved for", async () => {
    api.activate(GAME_A, "Race", layoutOf(placement("delta")));
    const page = await openGameOverlay();
    expect(page.layouts()).toContain("Race · Active");
    await page.pickGame(GAME_B);
    await waitFor(() => expect(page.layouts()).toEqual(["Race starter · Active", "Practice starter"]));
    await page.pickGame(GAME_A);
    await waitFor(() => expect(page.layouts()).toContain("Race · Active"));
  });

  test("a duplicate name is explained and the edits stay", async () => {
    api.activate(GAME_A, "Test layout", layoutOf(placement("delta")));
    const page = await openGameOverlay();
    await page.pickUnit("imperial");
    await saveCopyAs(page, "test layout");
    await waitFor(() => expect(page.alert()).toBe("A layout with this name already exists for this game."));
    expect(page.unsaved()).toBe(true);
    expect(api.names(GAME_A)).toEqual(["Test layout"]);
  });

  test("a starter cannot be deleted", async () => {
    api.activate(GAME_A, "Test layout", layoutOf(placement("delta")));
    const page = await openGameOverlay();
    expect(page.hasButton("Delete")).toBe(true);
    await page.pickLayout("Practice starter");
    expect(page.hasButton("Delete")).toBe(false);
  });

  test("a picked starter is sized for the primary monitor", async () => {
    api.host = { ...api.host, monitors: [{ id: "side", width: 1280, height: 720, primary: false }, { id: "primary", width: 2560, height: 1440, primary: true }] };
    api.displayedGame = GAME_A;
    api.selections[GAME_A] = "starter:practice";
    const page = await openGameOverlay();
    await page.pickLayout("Race starter");
    await page.pickUnit("imperial");
    await page.press("Save layout");
    await waitFor(() => expect(page.shown()).toBe("Race starter · Active"));
    const { placements } = api.active(GAME_A).layout;
    expect(Math.max(...placements.map(({ y, height }) => y + height))).toBe(1440);
  });

  test("a layout deleted elsewhere disappears and the active one is shown", async () => {
    api.activate(GAME_A, "Test layout", layoutOf(placement("delta")));
    api.presets.push(savedLayout("race", GAME_A, "Race", layoutOf(placement("fuel"))));
    const page = await openGameOverlay();
    await page.pickLayout("Race");
    expect(page.rows()).toEqual(["Fuel"]);
    api.presets = api.presets.filter((preset) => preset.id !== "race");
    await page.refresh();
    await waitFor(() => expect(page.shown()).toBe("Test layout · Active"));
    expect(page.layouts()).not.toContain("Race");
  });

  test("a change saved elsewhere replaces the shown layout without marking it edited", async () => {
    api.activate(GAME_A, "Test layout", layoutOf(placement("flags"), placement("fuel")));
    const page = await openGameOverlay();
    expect(page.rows()).toEqual(["Flags", "Fuel"]);
    api.presets[0]!.layout = layoutOf(placement("flags"));
    await page.refresh();
    await waitFor(() => expect(page.rows()).toEqual(["Flags"]));
    expect(page.unsaved()).toBe(false);
  });
});

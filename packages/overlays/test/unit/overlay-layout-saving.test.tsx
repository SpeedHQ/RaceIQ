import { waitFor } from "@raceiq/test-dom";
import { beforeEach, describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { OverlayApi, layoutOf, placement, savedLayout } from "../support/overlay-api";
import { openGameOverlay } from "../support/game-overlay-page";

initGameAdapters();

const GAME_A = "acc";
const GAME_B = "f1-2025";
const DELTA = layoutOf(placement("delta", 100, 100));
let api: OverlayApi;

beforeEach(() => { api = OverlayApi.install(); });

describe("saving an edited layout", () => {
  test("a starter is saved as a copy in use, numbered when the name is taken, and stays unchanged", async () => {
    api.displayedGame = GAME_A;
    const starter = api.active(GAME_A).layout;
    const page = await openGameOverlay();
    expect(page.editor().getByText(/Saving your changes creates a copy and uses it for/)).toBeDefined();
    await page.user.click(page.editor().getAllByRole("button", { name: /^Select: / })[0]!);
    await page.press(/^Remove: /);
    await page.press("Save layout");
    await waitFor(() => expect(page.unsaved()).toBe(false));
    expect(page.layouts()).toEqual(["Race starter", "Practice starter", "Race starter · Active"]);
    expect(api.active(GAME_A)).toMatchObject({ selection: api.presets[0]!.id, layout: { placements: starter.placements.slice(1) } });

    await page.pickLayout("Race starter");
    expect(page.rows()).toHaveLength(starter.placements.length);
    await page.pickUnit("imperial");
    await page.press("Save layout");
    await waitFor(() => expect(page.shown()).toBe("Race starter 2 · Active"));
    expect(api.active(GAME_A).layout.unit).toBe("imperial");
  });

  test("a copy past the limit shows the reason and keeps the edits", async () => {
    api.displayedGame = GAME_A;
    api.presets = Array.from({ length: 16 }, (_, index) => savedLayout(`saved-${index}`, GAME_A, `Layout ${index}`, DELTA));
    const page = await openGameOverlay();
    await page.pickUnit("imperial");
    await page.press("Save layout");
    await waitFor(() => expect(page.alert()).toBe("You can save up to 16 layouts per game. Delete one first."));
    expect(page.unsaved()).toBe(true);
    expect(page.unit().value).toBe("imperial");
    expect(page.shown()).toBe("Race starter · Active");
  });

  test("a copy that is saved but not activated says so and can be activated", async () => {
    api.displayedGame = GAME_A;
    api.intercept = ({ method, path }) => method === "PUT" && path.endsWith("/active-layout") ? Response.json({ error: "not-found" }, { status: 404 }) : undefined;
    const page = await openGameOverlay();
    await page.pickUnit("imperial");
    await page.press("Save layout");
    await waitFor(() => expect(page.alert()).toContain("was saved, but could not be made active"));
    expect(page.unsaved()).toBe(false);
    expect(page.layouts()).toEqual(["Race starter · Active", "Practice starter", "Race starter"]);

    api.intercept = () => undefined;
    await page.press(/^Use for /);
    await waitFor(() => expect(page.layouts()).toEqual(["Race starter", "Practice starter", "Race starter · Active"]));
    expect(page.alert()).toBeUndefined();
  });

  test("a rejected save keeps the edits and explains", async () => {
    api.activate(GAME_A, "Test layout", DELTA);
    api.intercept = ({ method, path }) => method === "PUT" && path.includes("/presets/") ? Response.json({ error: "invalid-preset" }, { status: 400 }) : undefined;
    const page = await openGameOverlay();
    expect(page.hasButton("Add widget")).toBe(false);
    await page.pickUnit("imperial");
    await page.press("Save layout");
    await waitFor(() => expect(page.alert()).toBe("The layout could not be saved. Your edits are kept; check the values and try again."));
    expect(page.unsaved()).toBe(true);
    expect(page.unit().value).toBe("imperial");
    expect(page.rows()).toEqual(["Delta"]);
    expect(api.active(GAME_A).layout).toEqual(DELTA);
  });
});

describe("leaving a layout with unsaved edits", () => {
  test("another game starting does not take the edits away or save them to that game", async () => {
    api.activate(GAME_B, "Other", DELTA);
    api.activate(GAME_A, "Test layout", DELTA);
    const page = await openGameOverlay();
    await page.pickUnit("imperial");
    api.displayedGame = GAME_B;
    await page.refresh();
    expect(page.game()).toBe(GAME_A);
    expect(page.unit().value).toBe("imperial");
    await page.press("Save layout");
    await waitFor(() => expect(page.unsaved()).toBe(false));
    expect(api.active(GAME_A).layout.unit).toBe("imperial");
    expect(api.active(GAME_B).layout.unit).toBe("metric");
  });

  test("keep editing stays, discard drops the edits, save stores them before leaving", async () => {
    api.activate(GAME_A, "Test layout", DELTA);
    const page = await openGameOverlay();
    await page.pickUnit("imperial");
    await page.pickGame(GAME_B);
    expect(page.dialog().getByText("Save your changes?")).toBeDefined();
    await page.user.click(page.dialog().getByRole("button", { name: "Keep editing" }));
    expect(page.game()).toBe(GAME_A);
    expect(page.unit().value).toBe("imperial");

    await page.pickLayout("Practice starter");
    await page.user.click(page.dialog().getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(page.shown()).toBe("Practice starter"));
    expect(api.active(GAME_A).layout.unit).toBe("metric");

    await page.pickLayout("Test layout · Active");
    expect(page.unit().value).toBe("metric");
    await page.pickUnit("imperial");
    await page.pickGame(GAME_B);
    await page.user.click(page.dialog().getByRole("button", { name: "Save layout" }));
    await waitFor(() => expect(page.game()).toBe(GAME_B));
    await waitFor(() => expect(page.shown()).toBe("Race starter · Active"));
    expect(api.active(GAME_A).layout.unit).toBe("imperial");
  });
});

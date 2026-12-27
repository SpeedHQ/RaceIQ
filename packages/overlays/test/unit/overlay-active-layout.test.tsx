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

describe("the layout a game uses", () => {
  test("every game starts with the Race starter in use", async () => {
    const page = await openGameOverlay();
    for (const gameId of [GAME_A, GAME_B]) {
      await page.pickGame(gameId);
      await waitFor(() => expect(page.shown()).toBe("Race starter · Active"));
      expect(page.rows().length).toBeGreaterThan(0);
      expect(page.hasButton(/^Use for /)).toBe(false);
    }
  });

  test("using a layout for one game marks it active there and leaves other games alone", async () => {
    api.displayedGame = GAME_A;
    const page = await openGameOverlay();
    await page.pickLayout("Practice starter");
    expect(page.shown()).toBe("Practice starter");
    await page.press(/^Use for /);
    await waitFor(() => expect(page.shown()).toBe("Practice starter · Active"));
    expect(page.hasButton(/^Use for /)).toBe(false);
    expect(api.selections).toEqual({ [GAME_A]: "starter:practice" });
    await page.pickGame(GAME_B);
    await waitFor(() => expect(page.shown()).toBe("Race starter · Active"));
  });

  test("the layout carried over from before layouts were per game is labelled and shown", async () => {
    api.presets.push(savedLayout(`carried-over:${GAME_A}`, GAME_A, "My layout 2", DELTA));
    api.selections[GAME_A] = `carried-over:${GAME_A}`;
    api.displayedGame = GAME_A;
    const page = await openGameOverlay();
    expect(page.shown()).toBe("My layout 2 · Active");
    expect(page.rows()).toEqual(["Delta"]);
  });

  test("deleting the active layout falls back to the Race starter", async () => {
    api.activate(GAME_A, "Test layout", DELTA);
    const page = await openGameOverlay();
    await page.press("Delete");
    expect(page.dialog().getByText(/Test layout/)).toBeDefined();
    expect(api.names(GAME_A)).toEqual(["Test layout"]);
    await page.user.click(page.dialog().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(page.shown()).toBe("Race starter · Active"));
    expect(api.names(GAME_A)).toEqual([]);
  });

  test("a delete confirmation keeps to the layout it was opened for when another game starts", async () => {
    api.activate(GAME_B, "Same name", DELTA);
    api.activate(GAME_A, "Same name", DELTA);
    const page = await openGameOverlay();
    await page.press("Delete");
    api.displayedGame = GAME_B;
    await page.refresh();
    await page.user.click(page.dialog().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(page.shown()).toBe("Race starter · Active"));
    expect(page.game()).toBe(GAME_A);
    expect(api.names(GAME_B)).toEqual(["Same name"]);
  });
});

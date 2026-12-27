import { fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { beforeEach, describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { OverlayCanvas } from "../../ui/components/OverlayCanvas";
import { HOST_STOPPED, OverlayApi, layoutOf, placement } from "../support/overlay-api";

initGameAdapters();

const MONITORS = [{ id: "screen", x: 0, y: 0, width: 1600, height: 1000, primary: true }];
const GAME_A = "acc";
const GAME_B = "f1-2025";
let api: OverlayApi;

beforeEach(() => { api = OverlayApi.install(); });

function openCanvas() {
  const { container, user, queryClient } = renderWithQueries(<OverlayCanvas monitors={MONITORS} />, testQueryClient());
  return { container, user, refresh: () => queryClient.invalidateQueries({ queryKey: ["overlays", "layout"] }) };
}

const drawnMenu = () => screen.queryByRole("button", { name: "Open menu" });

describe("overlay canvas", () => {
  test("draws nothing before any game was seen, then the layout of each game that starts", async () => {
    api.activate(GAME_A, "Layout A", layoutOf(placement("menu", 100, 100, 200, 60)));
    api.activate(GAME_B, "Layout B", layoutOf(placement("menu", 900, 100, 200, 60)));
    api.displayedGame = null;
    const { container, refresh } = openCanvas();
    await waitFor(() => expect(api.sent("GET", "/api/overlays/displayed-layout")).toHaveLength(1));
    expect(drawnMenu()).toBeNull();

    const menuLeft = () => [...container.querySelectorAll<HTMLElement>("[style*='left']")].map((element) => element.style.left);
    for (const [gameId, left] of [[GAME_A, "100px"], [GAME_B, "900px"], [GAME_A, "100px"]] as const) {
      api.displayedGame = gameId;
      await refresh();
      await waitFor(() => expect(menuLeft()).toContain(left));
      expect(drawnMenu()).not.toBeNull();
    }
  });

  test("edits begun for one game are saved to it after another game starts", async () => {
    api.activate(GAME_B, "Layout B", layoutOf(placement("fuel", 100, 700)));
    api.activate(GAME_A, "Layout A", layoutOf(placement("delta", 100, 700)));
    api.host = { ...HOST_STOPPED, state: "running", editing: true };
    const { user, refresh } = openCanvas();
    await waitFor(() => screen.getByText(/^Editing Layout A for /));
    screen.getByRole("button", { name: "Move Delta" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("Unsaved changes")).toBeDefined();

    api.displayedGame = GAME_B;
    await refresh();
    expect(screen.getByText(/^Editing Layout A for /)).toBeDefined();
    expect(screen.getByRole("button", { name: "Move Delta" })).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Save layout" }));
    await waitFor(() => screen.getByText(/^Editing Layout B for /));
    expect(api.active(GAME_A).layout.placements[0]).toMatchObject({ widget: "delta", x: 101, y: 700 });
    expect(api.active(GAME_B).layout).toEqual(layoutOf(placement("fuel", 100, 700)));
  });

  test("widgets selected with Ctrl+click move and save together, and Esc clears the selection", async () => {
    const [delta, fuel, relative] = [placement("delta", 40, 640, 400, 200), placement("fuel", 520, 640, 400, 200), placement("relative", 1000, 640, 400, 200)];
    api.activate(GAME_A, "Layout A", layoutOf(delta, fuel, relative));
    api.host = { ...HOST_STOPPED, state: "running", editing: true };
    const { container, user } = openCanvas();
    await waitFor(() => screen.getByText(/^Editing Layout A for /));
    const handle = (title: string) => screen.getByRole("button", { name: `Move ${title}` });
    const selected = () => ["Delta", "Fuel", "Relative"].filter((title) => handle(title).closest("[data-selected='true']"));
    expect(selected()).toEqual([]);

    fireEvent.pointerDown(handle("Delta"), { button: 0, ctrlKey: true });
    fireEvent.pointerDown(handle("Fuel"), { button: 0, ctrlKey: true });
    expect(selected()).toEqual(["Delta", "Fuel"]);

    handle("Delta").focus();
    await user.keyboard("{ArrowRight}{ArrowUp}");
    await user.click(screen.getByRole("button", { name: "Save layout" }));
    await waitFor(() => expect(api.sent("PUT", "/api/overlays/presets/")).toHaveLength(1));
    expect(api.sent("PUT", "/api/overlays/presets/")[0]!.body).toMatchObject({
      layout: { placements: [{ ...delta, x: 41, y: 639 }, { ...fuel, x: 521, y: 639 }, relative] },
    });

    expect(selected()).toEqual(["Delta", "Fuel"]);
    await user.keyboard("{Escape}");
    expect(selected()).toEqual([]);
    expect(container.querySelector("[data-selected]")).toBeNull();
  });
});

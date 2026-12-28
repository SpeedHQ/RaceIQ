import { fireEvent, waitFor, within } from "@raceiq/test-dom";
import { beforeEach, describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { OverlayApi, layoutOf, placement } from "../support/overlay-api";
import { openGameOverlay } from "../support/game-overlay-page";

initGameAdapters();

const GAME = "acc";
let api: OverlayApi;

beforeEach(() => { api = OverlayApi.install(); });

async function open(...placements: ReturnType<typeof placement>[]) {
  api.activate(GAME, "Test layout", layoutOf(...placements));
  const page = await openGameOverlay();
  const preview = within(page.editor().getByRole("group", { name: "Layout preview" }));
  const box = (name: string) => preview.getByRole("button", { name });
  return {
    ...page,
    preview,
    box,
    pressed: (name: string) => box(name).getAttribute("aria-pressed"),
    select: async (name: string) => {
      box(name).focus();
      await page.user.keyboard("{Enter}");
    },
    save: async () => {
      await page.press("Save layout");
      await waitFor(() => expect(page.unsaved()).toBe(false));
    },
    stored: () => api.active(GAME).layout.placements,
  };
}

describe("overlay layout inspector", () => {
  test("selecting a widget in the preview or the list shows only its settings", async () => {
    const page = await open(placement("delta", 100, 100), placement("fuel", 700, 100));
    expect(page.preview.getAllByRole("button")).toHaveLength(2);
    expect(page.pressed("Delta")).toBe("false");
    expect(page.editor().queryByRole("switch")).toBeNull();

    await page.select("Delta");
    expect(page.pressed("Delta")).toBe("true");
    expect(page.editor().getByRole("switch", { name: "Enabled: Delta" })).toBeDefined();
    expect(page.hasButton("Remove: Delta")).toBe(true);
    expect(page.editor().getByLabelText(/^Opacity/)).toBeDefined();
    expect(page.unsaved()).toBe(false);

    await page.press("Select: Fuel");
    expect([page.pressed("Fuel"), page.pressed("Delta")]).toEqual(["true", "false"]);
    expect(page.editor().getAllByRole("switch").map((control) => control.getAttribute("aria-label"))).toEqual(["Enabled: Fuel"]);
  });

  test("arrow keys nudge the selected widget, ten times further with Shift", async () => {
    const page = await open(placement("delta", 100, 100), placement("fuel", 700, 100));
    await page.select("Delta");
    await page.user.keyboard("{ArrowRight}");
    await page.save();
    const [first] = page.stored();
    const step = first!.x - 100;
    expect(step).toBeGreaterThanOrEqual(1);
    expect(first!.y).toBe(100);

    page.box("Delta").focus();
    await page.user.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await page.save();
    expect(page.stored()[0]).toMatchObject({ x: first!.x, y: 100 + step * 10, width: 420, height: 260 });
    expect(page.stored()[1]).toEqual(placement("fuel", 700, 100));
  });

  test("a disabled widget stays in the layout and a removed one leaves it", async () => {
    const page = await open(placement("delta", 100, 100), placement("fuel", 700, 100));
    await page.select("Fuel");
    await page.user.click(page.editor().getByRole("switch", { name: "Enabled: Fuel" }));
    await page.save();
    expect(page.stored().map(({ widget, enabled }) => [widget, enabled])).toEqual([["delta", true], ["fuel", false]]);
    expect(page.preview.getAllByRole("button")).toHaveLength(2);

    await page.select("Delta");
    await page.press("Remove: Delta");
    expect(page.preview.getAllByRole("button")).toHaveLength(1);
    await page.save();
    expect(page.stored().map(({ widget }) => widget)).toEqual(["fuel"]);
  });

  test("the reference of a brake points widget is saved with the layout", async () => {
    const page = await open({ ...placement("brakepoints"), reference: "last" });
    await page.select("Brake points");
    const reference = page.editor().getByRole<HTMLSelectElement>("combobox", { name: "Reference: Brake points" });
    expect(reference.value).toBe("last");
    await page.user.selectOptions(reference, "All-time best");
    await page.save();
    expect(page.stored()[0]).toMatchObject({ widget: "brakepoints", reference: "all-time-best" });
  });

  test("radar sensitivity and beep frequency are saved as settings and resize the range ring", async () => {
    const page = await open(placement("radar", 100, 100, 300, 300));
    await page.select("Proximity radar");
    const slider = (name: RegExp) => page.editor().getByLabelText<HTMLInputElement>(name);
    const stepTo = (name: RegExp, value: string) => {
      fireEvent.change(slider(name), { target: { value } });
      fireEvent.keyUp(slider(name), { key: "ArrowLeft" });
    };
    const ring = () => page.preview.getByTestId("radar-range-ring").getAttribute("r");
    expect([slider(/^Proximity radar sensitivity/).value, slider(/^Maximum beep frequency/).value, ring()]).toEqual(["90", "14", "18"]);

    stepTo(/^Proximity radar sensitivity/, "85");
    await waitFor(() => expect(api.settings.radioProximityRadarSensitivity).toBe(0.85));
    await waitFor(() => expect(ring()).toBe("17"));

    stepTo(/^Maximum beep frequency/, "13");
    await waitFor(() => expect(api.settings.radioProximityBeepMaxFrequencyHz).toBe(13));
    expect(ring()).toBe("17");
  });

  test("an empty layout says so and has nothing to save", async () => {
    const page = await open();
    expect(page.editor().getByText("No widgets placed yet.")).toBeDefined();
    expect(page.button("Save layout")).toHaveProperty("disabled", true);
  });
});

describe("editing on screen", () => {
  test("needs running overlays", async () => {
    const page = await open(placement("delta"));
    expect(page.button("Edit on screen")).toHaveProperty("disabled", true);
    expect(page.editor().getByText("Start overlays to edit them on screen.")).toBeDefined();
    expect(document.body.textContent).toContain("Set your game to borderless or windowed mode.");
  });

  test("starts for the displayed game while overlays run", async () => {
    api.host = { ...api.host, state: "running" };
    const page = await open(placement("delta"));
    expect(page.editor().queryByText("Start overlays to edit them on screen.")).toBeNull();
    await page.press("Edit on screen");
    await waitFor(() => expect(api.sent("POST", "/api/overlays/host/editing").map(({ body }) => body)).toEqual([{ editing: true, gameId: GAME }]));
  });
});

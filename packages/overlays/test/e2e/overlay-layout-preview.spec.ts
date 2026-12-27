import { expect, test, type Locator, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { DISPLAYED_GAME, HOST_STOPPED, canvasUrl, getDisplayedLayout, layoutOf, overlaySettings, placement, type StoredLayout, type StoredPlacement } from "./support/overlay-settings";

/**
 * Overlay layout preview (dashboard) and on-screen canvas multi-select.
 * Real backend + real client; only the desktop host status is mocked, as in overlay-layout.spec.ts.
 */

const CANVAS = { width: 1600, height: 1000 };
const settings = overlaySettings(runtime.seeded.dataDir);

function stored(layout: StoredLayout, widget: string): StoredPlacement {
  const found = layout.placements.find((entry) => entry.widget === widget);
  expect(found, `${widget} is stored`).toBeDefined();
  return found!;
}

async function openEditor(page: Page, state: "stopped" | "running" = "stopped") {
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { ...HOST_STOPPED, state } }));
  await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
  const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Overlay layout", exact: true }) });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await expect(editor.getByText("Loading overlay layout…")).toBeHidden({ timeout: 15_000 });
  const preview = editor.getByRole("group", { name: "Layout preview", exact: true });
  return {
    editor,
    preview,
    box: (title: string) => preview.getByRole("button", { name: title, exact: true }),
    save: editor.getByRole("button", { name: "Save layout", exact: true }),
    unsaved: editor.getByText("Unsaved changes"),
  };
}

async function dragBy(page: Page, handle: Locator, dx: number, dy: number): Promise<void> {
  const box = await handle.boundingBox();
  expect(box, "drag handle is laid out").not.toBeNull();
  const startX = box!.x + box!.width / 2;
  const startY = box!.y + box!.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx / 2, startY + dy / 2, { steps: 5 });
  await page.mouse.move(startX + dx, startY + dy, { steps: 5 });
  await page.mouse.up();
}

test.describe.configure({ mode: "serial" });

test.describe("overlay layout preview", () => {
  test.setTimeout(120_000);
  let original: ReturnType<typeof settings.read>;

  test.beforeAll(() => { original = settings.read(); });
  test.afterEach(() => settings.write(original));

  test("seeded placements render as preview boxes; selecting one shows its inspector", async ({ page }) => {
    settings.setActiveLayout(layoutOf([placement("delta", 100, 100), placement("fuel", 700, 100)]));
    const editor = await openEditor(page);

    await expect(editor.preview.getByRole("button")).toHaveCount(2);
    await expect(editor.box("Delta")).toHaveAttribute("aria-pressed", "false");
    await expect(editor.editor.getByRole("switch", { name: "Enabled: Delta", exact: true })).toHaveCount(0);

    await editor.box("Delta").click();
    await expect(editor.box("Delta")).toHaveAttribute("aria-pressed", "true");
    await expect(editor.editor.getByRole("switch", { name: "Enabled: Delta", exact: true })).toBeVisible();
    await expect(editor.editor.getByRole("button", { name: "Remove: Delta", exact: true })).toBeVisible();
    await expect(editor.editor.getByLabel("Opacity")).toBeVisible();
    await expect(editor.unsaved).toBeHidden();

    await editor.editor.getByRole("button", { name: "Select: Fuel", exact: true }).click();
    await expect(editor.box("Fuel")).toHaveAttribute("aria-pressed", "true");
    await expect(editor.box("Delta")).toHaveAttribute("aria-pressed", "false");
    await expect(editor.editor.getByRole("switch", { name: "Enabled: Fuel", exact: true })).toBeVisible();
  });

  test("radar widget inspector persists sensitivity and max beep frequency and updates its ring", async ({ page, request }) => {
    const displaySettings = (await (await request.get("/api/settings")).json()) as Record<string, unknown>;
    const originalSensitivity = displaySettings.radioProximityRadarSensitivity;
    const originalMaxFrequency = displaySettings.radioProximityBeepMaxFrequencyHz;
    settings.setActiveLayout(layoutOf([placement("radar", 100, 100, 300, 300)]));
    try {
      const editor = await openEditor(page);
      await editor.box("Proximity radar").click();
      const sensitivity = editor.editor.getByLabel(/^Proximity radar sensitivity/);
      const frequency = editor.editor.getByLabel(/^Maximum beep frequency/);
      await expect(sensitivity).toHaveValue("90");
      await expect(frequency).toHaveValue("14");
      await expect(editor.preview.getByTestId("radar-range-ring")).toHaveAttribute("r", "18");

      await sensitivity.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(editor.editor.getByLabel(/^Proximity radar sensitivity/)).toHaveValue("85");
      await expect.poll(async () => ((await (await request.get("/api/settings")).json()) as Record<string, unknown>).radioProximityRadarSensitivity).toBe(0.85);
      await expect(editor.preview.getByTestId("radar-range-ring")).toHaveAttribute("r", "17");

      await frequency.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(editor.editor.getByLabel(/^Maximum beep frequency/)).toHaveValue("13");
      await expect.poll(async () => ((await (await request.get("/api/settings")).json()) as Record<string, unknown>).radioProximityBeepMaxFrequencyHz).toBe(13);
      await expect(editor.preview.getByTestId("radar-range-ring")).toHaveAttribute("r", "17");
    } finally {
      await request.put("/api/settings", { data: { radioProximityRadarSensitivity: originalSensitivity, radioProximityBeepMaxFrequencyHz: originalMaxFrequency } });
    }
  });

  test("arrow keys nudge the selected box and Shift moves ten times further; Save persists", async ({ page, request }) => {
    settings.setActiveLayout(layoutOf([placement("delta", 100, 100), placement("fuel", 700, 100)]));
    const editor = await openEditor(page);

    await editor.box("Delta").focus();
    await page.keyboard.press("Enter");
    await expect(editor.box("Delta")).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press("ArrowRight");
    await expect(editor.unsaved).toBeVisible();
    await editor.save.click();
    await expect(editor.unsaved).toBeHidden();
    const first = stored(await getDisplayedLayout(request), "delta");
    const step = first.x - 100;
    expect(step, "one arrow press moves right").toBeGreaterThanOrEqual(1);
    expect(first.y).toBe(100);

    await editor.box("Delta").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await editor.save.click();
    await expect(editor.unsaved).toBeHidden();
    const second = stored(await getDisplayedLayout(request), "delta");
    expect(second.x - first.x).toBe(step * 10);
    expect(stored(await getDisplayedLayout(request), "fuel").x).toBe(700);
  });

  test("dragging a box moves it and its corner resizes it; Save persists", async ({ page, request }) => {
    settings.setActiveLayout(layoutOf([placement("delta", 100, 100), placement("fuel", 900, 500)]));
    const editor = await openEditor(page);

    await dragBy(page, editor.box("Delta"), 80, 50);
    await expect(editor.unsaved).toBeVisible();
    await editor.save.click();
    await expect(editor.unsaved).toBeHidden();
    const moved = stored(await getDisplayedLayout(request), "delta");
    expect(moved.x).toBeGreaterThan(100);
    expect(moved.y).toBeGreaterThan(100);
    expect(moved.width).toBe(420);
    expect(moved.height).toBe(260);
    expect(stored(await getDisplayedLayout(request), "fuel")).toMatchObject({ x: 900, y: 500 });

    await expect(editor.box("Delta")).toHaveAttribute("aria-pressed", "true");
    const corner = editor.box("Delta").locator("span[aria-hidden='true']");
    await dragBy(page, corner, 40, 30);
    await editor.save.click();
    await expect(editor.unsaved).toBeHidden();
    const resized = stored(await getDisplayedLayout(request), "delta");
    expect(resized.width).toBeGreaterThan(420);
    expect(resized.height).toBeGreaterThan(260);
    expect({ x: resized.x, y: resized.y }).toEqual({ x: moved.x, y: moved.y });
  });

  test("Remove drops the selected widget from the layout; Enabled switch keeps it disabled", async ({ page, request }) => {
    settings.setActiveLayout(layoutOf([placement("delta", 100, 100), placement("fuel", 700, 100)]));
    const editor = await openEditor(page);

    await editor.box("Fuel").click();
    await editor.editor.getByRole("switch", { name: "Enabled: Fuel", exact: true }).click();
    await editor.save.click();
    await expect(editor.unsaved).toBeHidden();
    expect(stored(await getDisplayedLayout(request), "fuel").enabled).toBe(false);
    await expect(editor.preview.getByRole("button")).toHaveCount(2);

    await editor.box("Delta").click();
    await editor.editor.getByRole("button", { name: "Remove: Delta", exact: true }).click();
    await expect(editor.preview.getByRole("button")).toHaveCount(1);
    await expect(editor.box("Delta")).toHaveCount(0);
    await editor.save.click();
    await expect(editor.unsaved).toBeHidden();
    expect((await getDisplayedLayout(request)).placements.map((entry) => entry.widget)).toEqual(["fuel"]);
  });

  test("Edit on screen is disabled with a hint while overlays are stopped and enabled when running", async ({ page }) => {
    settings.setActiveLayout(layoutOf([placement("delta", 100, 100)]));
    const stopped = await openEditor(page, "stopped");
    const editOnScreen = stopped.editor.getByRole("button", { name: "Edit on screen", exact: true });
    await expect(editOnScreen).toBeDisabled();
    await expect(stopped.editor.getByText("Start overlays to edit them on screen.")).toBeVisible();
    await expect(page.getByText("Set your game to borderless or windowed mode.")).toBeVisible();

    await page.unroute("**/api/overlays/host");
    const running = await openEditor(page, "running");
    await expect(running.editor.getByRole("button", { name: "Edit on screen", exact: true })).toBeEnabled();
    await expect(running.editor.getByText("Start overlays to edit them on screen.")).toHaveCount(0);
    const editing = page.waitForRequest((request) => request.url().endsWith("/api/overlays/host/editing"));
    await running.editor.getByRole("button", { name: "Edit on screen", exact: true }).click();
    expect((await editing).postDataJSON()).toEqual({ editing: true, gameId: DISPLAYED_GAME });
  });
});

test.describe("overlay canvas multi-select", () => {
  test.setTimeout(120_000);
  let original: ReturnType<typeof settings.read>;

  test.beforeAll(() => { original = settings.read(); });
  test.afterEach(() => settings.write(original));

  test("Ctrl+click selects several widgets, dragging one moves the group, Esc clears", async ({ browser, request }) => {
    // Below the edit toolbar (top centre, up to ~580px tall) so nothing covers the widgets.
    settings.setActiveLayout(layoutOf([placement("delta", 40, 640, 400, 200), placement("fuel", 520, 640, 400, 200), placement("relative", 1000, 640, 400, 200)]));
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: CANVAS, deviceScaleFactor: 1 });
    const page = await context.newPage();
    try {
      await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { ...HOST_STOPPED, state: "running", editing: true } }));
      await page.goto(canvasUrl(CANVAS.width, CANVAS.height), { waitUntil: "domcontentloaded" });

      const handle = (title: string) => page.getByRole("button", { name: `Move ${title}`, exact: true });
      const widgetBox = (title: string) => page.locator("div[class*='group/overlay']").filter({ has: handle(title) });
      const selected = page.locator("[data-selected='true']");
      await expect(handle("Delta")).toBeVisible({ timeout: 60_000 });
      await expect(selected).toHaveCount(0);

      await handle("Delta").click({ modifiers: ["Control"] });
      await handle("Fuel").click({ modifiers: ["Control"] });
      await expect(widgetBox("Delta")).toHaveAttribute("data-selected", "true");
      await expect(widgetBox("Fuel")).toHaveAttribute("data-selected", "true");
      await expect(widgetBox("Relative")).not.toHaveAttribute("data-selected", "true");
      await expect(selected).toHaveCount(2);

      const before = {
        delta: (await widgetBox("Delta").boundingBox())!,
        fuel: (await widgetBox("Fuel").boundingBox())!,
        relative: (await widgetBox("Relative").boundingBox())!,
      };
      await page.keyboard.down("Alt");
      await dragBy(page, handle("Delta"), 60, -40);
      await page.keyboard.up("Alt");
      const moved = async (title: "delta" | "fuel" | "relative") => {
        const after = (await widgetBox(title === "delta" ? "Delta" : title === "fuel" ? "Fuel" : "Relative").boundingBox())!;
        return { dx: Math.round(after.x - before[title].x), dy: Math.round(after.y - before[title].y) };
      };
      await expect.poll(() => moved("delta")).toEqual({ dx: 60, dy: -40 });
      expect(await moved("fuel")).toEqual({ dx: 60, dy: -40 });
      expect(await moved("relative")).toEqual({ dx: 0, dy: 0 });
      await expect(selected).toHaveCount(2);

      await page.getByRole("button", { name: "Save layout", exact: true }).click();
      await expect.poll(async () => stored(await getDisplayedLayout(request), "delta").x).toBe(100);
      const saved = await getDisplayedLayout(request);
      expect(stored(saved, "delta")).toMatchObject({ x: 100, y: 600 });
      expect(stored(saved, "fuel")).toMatchObject({ x: 580, y: 600 });
      expect(stored(saved, "relative")).toMatchObject({ x: 1000, y: 640 });

      await page.keyboard.press("Escape");
      await expect(selected).toHaveCount(0);

      await handle("Relative").click({ modifiers: ["Control"] });
      await expect(selected).toHaveCount(1);
      await page.mouse.click(CANVAS.width - 20, 300);
      await expect(selected).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

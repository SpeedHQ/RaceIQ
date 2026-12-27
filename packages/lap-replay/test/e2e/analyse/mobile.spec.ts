import { expect, test } from "@playwright/test";
import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import { resetPanelLayouts } from "@raceiq/e2e-support/support/panel-layouts";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

for (const [gameId, prefix] of [["fm-2023", "fm23"], ["f1-2025", "f125"]] as const) {
  test(`Replay keeps mobile controls and compact dashboard usable for ${gameId}`, async ({ page, request }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    const dataId = "replay-data-panel", telemetryId = "replay-telemetry-panel", segmentsId = "replay-segments-panel", aiId = "replay-ai-panel";
    const seeded = {
      widths: {},
      railWidth: null,
      docked: [dataId, telemetryId],
      order: [dataId, telemetryId],
      // The premade pages were already offered, so this layout keeps exactly the pages it saved.
      knownPresets: ["classic", "basics", "current", "corners", "car", "braking", "traction", "hybrid", "racing-line"],
      pages: [{ widths: {}, railWidth: null, docked: [segmentsId], order: [segmentsId] }],
    };
    expect((await request.put("/api/settings/panel-layouts/replay-panel-width", { data: seeded })).ok()).toBe(true);
    const lap = await getSeededLapMeta(request, gameId);
    await page.goto(`/${prefix}/sessions/${lap.sessionId}/replay/${lap.id}`);
    const workspace = page.locator("[data-spectate-workspace]");
    const clock = workspace.locator("[data-spectate-playback]");
    const scene = workspace.locator("[data-replay-scene]");
    await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
    const dash = workspace.getByRole("region", { name: "Inputs", exact: true });
    const overview = workspace.getByRole("region", { name: "Circuit overview", exact: true });
    await expect(overview).toHaveCSS("opacity", "1");
    const [overviewBox, toolbarBox] = await Promise.all([overview.boundingBox(), scene.getByRole("toolbar").first().boundingBox()]);
    expect(overviewBox!.x, "the circuit overview must not cover the toolbar").toBeGreaterThanOrEqual(toolbarBox!.x + toolbarBox!.width);
    expect(overviewBox!.width).toBeGreaterThan(220);
    const marker = overview.locator('[data-seek-distance]').nth(1);
    const distance = Number(await marker.getAttribute("data-seek-distance"));
    await marker.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => Math.abs(Number(await clock.getAttribute("data-a-distance")) - distance)).toBeLessThan(5);
    await scene.getByRole("button", { name: "Close Circuit overview", exact: true }).click();
    await expect(overview).toHaveCount(0);
    await scene.getByRole("switch", { name: "Circuit overview", exact: true }).click();
    await expect(overview).toHaveCSS("opacity", "1");
    await scene.getByRole("button", { name: "Close Circuit overview", exact: true }).click();
    const rail = workspace.locator("[data-panel-rail]");
    const pages = workspace.locator("[data-dock-pages]");
    const stackedPanelIds = () => workspace.locator("[data-panel-titlebar]").evaluateAll((bars) => bars.map((bar) => bar.getAttribute("data-panel-titlebar")!));
    const expectOnlyAiToggle = async () => {
      expect(await page.locator("[data-panel-toggle]").evaluateAll((toggles) => toggles.map((toggle) => toggle.getAttribute("data-panel-toggle")))).toEqual([aiId]);
    };
    for (const size of [{ width: 320, height: 844 }, { width: 390, height: 844 }, { width: 800, height: 390 }]) {
      await page.setViewportSize(size);
      await expect.poll(async () => {
        const [playback, panels] = await Promise.all([clock.boundingBox(), rail.boundingBox()]);
        return panels!.y >= playback!.y + playback!.height;
      }).toBe(true);
      // AC24: the top bar holds the page strip and the AI button only; no panel tabs.
      await expectOnlyAiToggle();
      await expect(page.locator("[data-dock-done], [data-dock-catalog]")).toHaveCount(0);
      // The strip scrolls sideways inside itself when the pages outnumber the screen; it never widens the page.
      expect(await pages.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth && document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // AC25, AC28: docked panels stack vertically in page order, each with a labelled title bar.
      expect(await stackedPanelIds()).toEqual([dataId, telemetryId]);
      for (const id of [dataId, telemetryId]) {
        await expect(page.locator(`[data-panel-titlebar="${id}"]`)).toContainText(/\S/);
        await expect(page.locator(`section#${id}`)).toBeVisible();
      }
      const [dataBox, telemetryBox] = await Promise.all([page.locator(`#${dataId}`).boundingBox(), page.locator(`#${telemetryId}`).boundingBox()]);
      expect(telemetryBox!.y).toBeGreaterThanOrEqual(dataBox!.y + dataBox!.height - 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      // The phone scene area is capped at 60% of the screen so docked widgets show below; the scene keeps at least a third of it.
      const [sceneHeight, sceneArea] = await scene.evaluate((element) => [element.clientHeight, element.closest("main")!.clientHeight]);
      expect(sceneArea).toBeGreaterThanOrEqual(256);
      expect(sceneHeight * 3).toBeGreaterThanOrEqual(sceneArea);
      expect(await dash.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      if (size.width < 640) {
        expect((await dash.boundingBox())!.height).toBeLessThan(160);
        const tops = await dash.locator(":scope > div").evaluateAll((elements) => elements.slice(0, 5).map((element) => element.getBoundingClientRect().top));
        expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
        for (const button of await workspace.locator('[role="toolbar"] button, [data-spectate-playback] button').all()) {
          expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await clock.scrollIntoViewIfNeeded();
    await pages.hover();
    await page.mouse.wheel(0, 200);
    const navigation = page.getByRole("button", { name: "Open navigation", exact: true });
    const header = page.locator("[data-replay-page-header]");
    const navigationHeader = page.locator("header").filter({ has: navigation });
    await expect.poll(async () => {
      const box = (await header.boundingBox())!;
      const menu = (await navigationHeader.boundingBox())!;
      return box.y + box.height <= menu.y + menu.height;
    }).toBe(true);
    await expect(navigation).toBeInViewport();
    await header.scrollIntoViewIfNeeded();
    await expect(header.getByRole("combobox", { name: "Search laps...", exact: true })).toBeInViewport();
    await expect(navigation).toBeInViewport();
    const seek = clock.getByRole("slider", { name: "Replay position", exact: true });
    await seek.press("Home");
    await seek.press("ArrowRight");
    await expect(clock).toHaveAttribute("data-time", "0.001");
    await clock.getByRole("combobox", { name: "Playback speed", exact: true }).selectOption("2");
    await clock.getByRole("button", { name: "Play replay", exact: true }).click();
    await expect.poll(async () => Number(await clock.getAttribute("data-time"))).toBeGreaterThan(0.001);
    await clock.getByRole("button", { name: "Pause replay", exact: true }).click();
    await expect(clock).toHaveAttribute("data-playing", "false");
    // AC28: the page strip switches pages.
    const pageButton = (index: number) => pages.locator(`[data-dock-page="${index}"]`);
    await expect(pageButton(0)).toHaveAttribute("aria-pressed", "true");
    await pageButton(1).click();
    await expect(pageButton(1)).toHaveAttribute("aria-pressed", "true");
    await expect(workspace.locator(`#${segmentsId}`)).toBeVisible();
    await expect.poll(async () => Math.abs((await workspace.locator(`#${segmentsId}`).boundingBox())!.x - (await rail.boundingBox())!.x)).toBeLessThanOrEqual(1);
    await expect(workspace.locator(`#${dataId}`)).toHaveCount(0);
    expect(await stackedPanelIds()).toEqual([segmentsId]);
    await expectOnlyAiToggle();
    expect(await rail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await pageButton(0).click();
    await expect(pageButton(0)).toHaveAttribute("aria-pressed", "true");
    await expect(workspace.locator(`#${segmentsId}`)).toHaveCount(0);
    await expect(workspace.locator(`#${dataId}`)).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expectOnlyAiToggle();
    const separator = page.getByRole("separator", { name: "Resize panels", exact: true });
    await expect(separator).toBeVisible();
    const before = Number(await separator.getAttribute("aria-valuenow"));
    await separator.press("ArrowRight");
    await expect(separator).toHaveAttribute("aria-valuenow", String(before - 20));
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(separator).toHaveCount(0);
    await expect(workspace.locator(`#${dataId}`)).toBeVisible();
    await expect(dash.getByText("Steering input", { exact: true })).toBeVisible();
  });
}

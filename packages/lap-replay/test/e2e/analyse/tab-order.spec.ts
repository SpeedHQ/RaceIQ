import { expect, test, type Locator, type Page } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { resetPanelLayouts, savedPanelLayout } from "@raceiq/e2e-support/support/panel-layouts";
import { actionsMenu } from "../../support/dock-actions";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

const box = async (locator: Locator) => (await locator.boundingBox())!;

async function startEdit(page: Page) {
  await actionsMenu(page).click();
  await page.getByRole("menuitem", { name: /^Edit dock/ }).click();
}

const finishEdit = (page: Page) => page.locator("[data-dock-done]").click();

for (const single of [true, false]) {
  for (const width of [1440, 390]) {
    test(`${single ? "Replay" : "Spectate"} title bars retain drag order across Done and reload at ${width}px`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: 1000 });
      const pair = await getDistinctPair(request, "fm-2023");
      const prefix = single ? "replay" : "spectate";
      const key = `${prefix}-panel-width`;
      const dataId = `${prefix}-data-panel`, telemetryId = `${prefix}-telemetry-panel`, aiId = `${prefix}-ai-panel`;
      const carId = `${prefix}-${single ? "car" : "2d"}-panel`, insightsId = `${prefix}-insights-panel`;
      const seed = async (docked: string[]) => {
        const layout = { widths: {}, railWidth: null, docked, order: docked, knownPresets: ["classic"] };
        expect((await request.put(`/api/settings/panel-layouts/${key}`, { data: layout })).ok()).toBe(true);
        return layout;
      };
      const seeded = await seed([telemetryId, dataId]);
      await page.goto(single ? `/fm23/sessions/${pair.lapA.sessionId}/replay/${pair.lapA.id}` : `/fm23/compare?${compareQuery(pair)}&view=spectate`);
      const workspace = page.locator("[data-spectate-workspace]");
      await expect(workspace).toBeVisible();
      await expect(workspace.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true");
      const titlebar = (id: string) => page.locator(`[data-panel-titlebar="${id}"]`);
      const section = (id: string) => page.locator(`section#${id}`);
      const rail = workspace.locator("[data-panel-rail]");
      const edit = page.locator("[data-dock-done]");
      const catalog = page.locator("[data-dock-catalog]");
      const titlebarOrder = () => workspace.locator("[data-panel-titlebar]").evaluateAll((bars) => bars.map((bar) => bar.getAttribute("data-panel-titlebar")!));
      const columnOrder = () => workspace.locator("[data-panel-column]").evaluateAll((columns) =>
        columns.flatMap((column) => [...column.querySelectorAll(":scope > [data-panel-drop] > section")].map((panel) => panel.id)));
      const expectTitlebarInsideSection = async (id: string) => {
        await expect(section(id)).toBeVisible();
        await expect(titlebar(id)).toBeVisible();
        await expect(titlebar(id)).toContainText(/\S/);
        await expect.poll(async () => {
          const [outer, bar] = [await box(section(id)), await box(titlebar(id))];
          return Math.max(outer.x - bar.x, outer.y - bar.y, bar.x + bar.width - (outer.x + outer.width), bar.y + bar.height - (outer.y + outer.height));
        }).toBeLessThanOrEqual(1);
      };
      const mouseDrag = async (from: string, to: string, cancel = false) => {
        await titlebar(from).scrollIntoViewIfNeeded();
        const start = await box(titlebar(from)), end = await box(titlebar(to));
        await page.mouse.move(start.x + Math.min(24, start.width / 4), start.y + start.height / 2);
        await page.mouse.down();
        await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
        if (cancel) await page.keyboard.press("Escape");
        await page.mouse.up();
      };

      // AC24: AI is the only panel with a header toggle.
      expect(await page.locator("[data-panel-toggle]").evaluateAll((toggles) => toggles.map((toggle) => toggle.getAttribute("data-panel-toggle")))).toEqual([aiId]);
      // AC25: every docked panel is visible with a labelled title bar inside its section.
      for (const id of [telemetryId, dataId]) await expectTitlebarInsideSection(id);

      if (width < 800) {
        // The page strip and AI button replace the tabs; panels stack in page order and nothing edits.
        await expect(edit).toHaveCount(0);
        expect(await titlebarOrder()).toEqual([telemetryId, dataId]);
        const [first, second] = [await box(section(telemetryId)), await box(section(dataId))];
        expect(second.y).toBeGreaterThanOrEqual(first.y + first.height - 1);
        const touch = await page.context().newCDPSession(page);
        const start = await box(titlebar(dataId)), end = await box(titlebar(telemetryId));
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start.x + 24, y: start.y + start.height / 2, id: 1 }] });
        await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: end.x + 24, y: end.y + end.height / 2, id: 1 }] });
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        expect(await titlebarOrder()).toEqual([telemetryId, dataId]);
        await touch.detach();
        await page.reload();
        await expect(workspace).toBeVisible();
        expect(await titlebarOrder()).toEqual([telemetryId, dataId]);
        // Mobile never rewrites the desktop layout.
        expect(await savedPanelLayout(request, key)).toEqual(seeded);
        return;
      }

      expect(await columnOrder()).toEqual([telemetryId, dataId]);
      // AC27: a closed AI panel adds no width.
      await expect(section(aiId)).toHaveCount(0);
      const [workspaceBox, railBox] = [await box(workspace), await box(rail)];
      expect(Math.abs(workspaceBox.x + workspaceBox.width - (railBox.x + railBox.width))).toBeLessThanOrEqual(1);

      // AC26: outside edit mode a title bar drag changes nothing.
      await mouseDrag(dataId, telemetryId);
      expect(await columnOrder()).toEqual([telemetryId, dataId]);

      // AC26: in edit mode the drag reorders, and Done persists it.
      await startEdit(page);
      await expect(catalog).toBeVisible();
      await mouseDrag(dataId, telemetryId);
      await expect.poll(columnOrder).toEqual([dataId, telemetryId]);
      await finishEdit(page);
      await expect(catalog).toHaveCount(0);
      await expect.poll(async () => (await savedPanelLayout(request, key) as { order?: string[] }).order?.slice(0, 2)).toEqual([dataId, telemetryId]);
      await page.reload();
      await expect(workspace).toBeVisible();
      await expect.poll(columnOrder).toEqual([dataId, telemetryId]);
      for (const id of [dataId, telemetryId]) await expectTitlebarInsideSection(id);

      // A drag cancelled with Escape keeps the committed order.
      await startEdit(page);
      await expect(catalog).toBeVisible();
      await mouseDrag(telemetryId, dataId, true);
      expect(await columnOrder()).toEqual([dataId, telemetryId]);
      if (await catalog.isVisible()) await finishEdit(page);
      await expect(catalog).toHaveCount(0);
      expect(await columnOrder()).toEqual([dataId, telemetryId]);

      // A second pair of panels reorders the same way, in the same session.
      await seed([carId, insightsId]);
      await page.reload();
      await expect(workspace).toBeVisible();
      await expect.poll(columnOrder).toEqual([carId, insightsId]);
      await startEdit(page);
      await expect(catalog).toBeVisible();
      await mouseDrag(insightsId, carId);
      await expect.poll(columnOrder).toEqual([insightsId, carId]);
      await finishEdit(page);
      await expect(catalog).toHaveCount(0);
      await page.reload();
      await expect(workspace).toBeVisible();
      await expect.poll(columnOrder).toEqual([insightsId, carId]);
    });
  }
}

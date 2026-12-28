import { fireEvent, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { AI, CAR, DATA, INSIGHTS, TELEMETRY, card, drag, openWorkspace, ownPage, settingsServer, slide, titleBar } from "../support/workspace-dock";

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

test("a title bar dragged onto another panel shares its column, and onto a title bar gets its own", async () => {
  const server = settingsServer(ownPage([TELEMETRY, DATA, INSIGHTS]));
  const page = await openWorkspace(server);
  await page.run("Edit dock");
  expect(await drag(titleBar(INSIGHTS), page.section(TELEMETRY)!, { at: 0.8 })).toBe("below");
  expect(page.columns()).toEqual([[TELEMETRY, INSIGHTS], [DATA]]);
  expect(await drag(titleBar(DATA), page.section(TELEMETRY)!, { at: 0.2 })).toBe("above");
  expect(page.columns()).toEqual([[DATA, TELEMETRY, INSIGHTS]]);
  await page.press("Done");
  const again = await page.reload({ freshBrowser: true });
  expect(again.columns()).toEqual([[DATA, TELEMETRY, INSIGHTS]]);

  await again.run("Edit dock");
  await drag(titleBar(INSIGHTS), titleBar(DATA));
  expect(again.columns()).toEqual([[INSIGHTS], [DATA, TELEMETRY]]);
});

test("a card dropped on the upper half of a panel docks above it", async () => {
  const page = await openWorkspace(settingsServer(ownPage([TELEMETRY, DATA])));
  await page.run("Edit dock");
  expect(await drag(card(INSIGHTS), page.section(DATA)!, { at: 0.2 })).toBe("above");
  expect(page.columns()).toEqual([[TELEMETRY], [INSIGHTS, DATA]]);
});

test("stacked panels trade height at the line between them and keep the split", async () => {
  const server = settingsServer(ownPage([TELEMETRY, DATA], { stacks: [[TELEMETRY, DATA]] }));
  const page = await openWorkspace(server);
  expect(page.columns()).toEqual([[TELEMETRY, DATA]]);
  const heights = (upper: number, lower: number) => {
    for (const [id, height] of [[TELEMETRY, upper], [DATA, lower]] as const) {
      const row = document.querySelector<HTMLElement>(`[data-panel-drop="${id}"]`)!;
      row.getBoundingClientRect = () => new DOMRect(0, 0, 400, height);
    }
  };
  const separator = () => screen.getByRole("separator", { name: "Resize Telemetry and Data" });
  const share = () => Number(separator().getAttribute("aria-valuenow"));
  expect(share()).toBe(50);
  heights(400, 400);
  await slide(separator(), { y: 80 });
  expect(share()).toBe(60);
  heights(480, 320);
  fireEvent.keyDown(separator(), { key: "ArrowUp" });
  await page.flush();
  expect(share()).toBeLessThan(60);
  heights(460, 340);
  await slide(separator(), { y: 5_000 });
  expect(share()).toBe(88);
  await page.reload({ freshBrowser: true });
  expect(share()).toBe(88);
});

test("a new column order is saved with Done, and Escape during a drag keeps the old order", async () => {
  const server = settingsServer(ownPage([TELEMETRY, CAR, DATA]));
  const page = await openWorkspace(server);
  await page.run("Edit dock");
  await drag(titleBar(DATA), titleBar(TELEMETRY));
  const moved = page.columns();
  expect(moved).not.toEqual([[TELEMETRY], [CAR], [DATA]]);
  expect(moved.flat().toSorted()).toEqual([TELEMETRY, CAR, DATA].toSorted());
  await drag(titleBar(moved.flat().at(-1)!), titleBar(moved.flat()[0]!), { cancel: () => page.user.keyboard("{Escape}") });
  expect(page.columns()).toEqual(moved);
  expect(page.prompt()).toBeNull();
  await page.press("Done");
  expect((await page.reload({ freshBrowser: true })).columns()).toEqual(moved);
});

test("the AI panel opens at the right edge on every page and a closed one takes no room", async () => {
  const server = settingsServer(ownPage([TELEMETRY], { name: "One", pages: [{ widths: {}, railWidth: null, docked: [DATA, INSIGHTS], order: [DATA, INSIGHTS], name: "Two" }] }));
  const page = await openWorkspace(server);
  const rail = () => document.querySelector<HTMLElement>("[data-panel-rail]")!.style.width;
  const closed = rail();
  expect(page.titleBars()).toEqual([TELEMETRY]);
  await page.press("AI Analysis");
  expect(page.titleBars()).toEqual([TELEMETRY, AI]);
  expect(screen.getByText("AI Analysis content")).toBeDefined();
  await page.openPage("Two");
  expect(page.titleBars()).toEqual([DATA, INSIGHTS, AI]);
  await page.openPage("One");
  await page.press("AI Analysis");
  expect(page.titleBars()).toEqual([TELEMETRY]);
  expect(rail()).toBe(closed);
  const header = Array.from(document.querySelectorAll("[data-dock-toggle], [data-panel-toggle]"));
  expect(header.at(-1)!.getAttribute("data-panel-toggle")).toBe(AI);
});

import { act, fireEvent, screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { DATA, TELEMETRY, openWorkspace, ownPage, placeTabs, settingsServer, POINTER } from "../support/workspace-dock";

const named = (name: string) => ({ widths: {}, railWidth: null, docked: [DATA], order: [DATA], name });
const pages = (names: readonly string[], activePage = 0): ReplayPanelLayout =>
  ownPage([TELEMETRY], { name: names[0], pages: names.slice(1).map(named), activePage });

beforeEach(() => localStorage.clear());
afterEach(() => {
  jest.useRealTimers();
  mock.restore();
});

test("the menu moves the active page one place and stops at both ends", async () => {
  const server = settingsServer(pages(["One", "Two", "Three"]));
  const page = await openWorkspace(server);
  expect((await page.explain("Move page left"))!.enabled).toBe(false);
  await page.run("Move page right");
  expect(page.pageNames()).toEqual(["Two", "One", "Three"]);
  expect(page.activePage()).toBe("One");
  await page.run("Move page right");
  expect((await page.explain("Move page right"))!.enabled).toBe(false);
  await page.run("Move page left");
  expect(page.pageNames()).toEqual(["Two", "One", "Three"]);
  expect((await page.reload({ freshBrowser: true })).pageNames()).toEqual(["Two", "One", "Three"]);
});

test("dragging a page tab reorders the pages without opening the dragged page", async () => {
  const server = settingsServer(pages(["One", "Two", "Three"]));
  const page = await openWorkspace(server);
  placeTabs(page.tabs());
  const three = page.tab("Three");
  fireEvent.pointerDown(three, { ...POINTER, clientX: 250 });
  fireEvent.pointerMove(three, { ...POINTER, clientX: 20 });
  fireEvent.pointerUp(three, { ...POINTER, clientX: 20 });
  fireEvent.click(three);
  await page.flush();
  expect(page.pageNames()).toEqual(["Three", "One", "Two"]);
  expect(page.activePage()).toBe("One");
  expect((await page.reload({ freshBrowser: true })).pageNames()).toEqual(["Three", "One", "Two"]);
});

test("a deleted page can be undone by name, in its old place", async () => {
  const server = settingsServer(pages(["One", "Two", "Three"], 1));
  const page = await openWorkspace(server);
  await page.run("Delete page");
  expect(page.pageNames()).toEqual(["One", "Three"]);
  expect(screen.getByText("Deleted “Two”")).toBeDefined();
  await page.press("Undo");
  expect(page.pageNames()).toEqual(["One", "Two", "Three"]);
  expect(page.activePage()).toBe("Two");
  expect(screen.queryByText("Deleted “Two”")).toBeNull();
  expect((await page.reload({ freshBrowser: true })).pageNames()).toEqual(["One", "Two", "Three"]);
});

test("the undo notice leaves after ten seconds, but not while the pointer is on it", async () => {
  const server = settingsServer(pages(["One", "Two"], 1));
  const page = await openWorkspace(server);
  await page.explain("Delete page");
  const remove = await page.action("Delete page");
  jest.useFakeTimers();
  fireEvent.click(remove!);
  const notice = () => screen.queryByText("Deleted “Two”");
  const wait = (milliseconds: number) => act(() => { jest.advanceTimersByTime(milliseconds); });
  const toast = notice()!.closest("[data-dock-page-undo]")!;
  wait(6_000);
  fireEvent.mouseEnter(toast);
  wait(30_000);
  expect(notice()).not.toBeNull();
  fireEvent.mouseLeave(toast);
  wait(9_999);
  expect(notice()).not.toBeNull();
  wait(1);
  expect(notice()).toBeNull();
  jest.useRealTimers();
  await page.flush();
  expect((await page.reload({ freshBrowser: true })).pageNames()).toEqual(["One"]);
});

test("a full dock blocks new pages and says why", async () => {
  const names = Array.from({ length: 20 }, (_, index) => `Page ${index + 1}`);
  const page = await openWorkspace(settingsServer(pages(names)));
  const limit = "The dock holds up to 20 pages. Delete a page to add another.";
  for (const name of ["New page", "Duplicate page"]) {
    const action = (await page.explain(name))!;
    expect(action.enabled).toBe(false);
    expect(action.text).toContain(limit);
  }
  expect((await page.explain("Edit dock"))!.enabled).toBe(true);
  await page.run("Delete page");
  expect((await page.explain("New page"))!.enabled).toBe(true);
});

test("a full dock also blocks Edit on a built-in page, which would add a copy", async () => {
  const layout = pages(Array.from({ length: 20 }, (_, index) => `Page ${index + 1}`));
  const page = await openWorkspace(settingsServer({ ...layout, name: undefined, preset: "classic" }));
  expect(page.activePage()).toBe("Overview");
  expect(await page.explain("Edit dock")).toEqual({ enabled: false, text: expect.stringContaining("The dock holds up to 20 pages.") });
});

test("pages cut off by the strip are listed under More pages and open from there", async () => {
  const page = await openWorkspace(settingsServer(pages(["One", "Two", "Three", "Four"])));
  placeTabs(page.tabs());
  fireEvent.scroll(screen.getByRole("group", { name: "Dock pages" }));
  await page.user.click(await screen.findByRole("button", { name: "More pages" }));
  const items = await screen.findAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual(["Three", "Four"]);
  await page.user.click(items[1]!);
  await page.flush();
  expect(page.activePage()).toBe("Four");
});

test("hiding the dock closes its panels across reloads; picking the current page shows them again", async () => {
  const server = settingsServer(pages(["One", "Two"]));
  const page = await openWorkspace(server);
  const width = () => Number(document.querySelector("[data-panel-width]")!.getAttribute("data-panel-width"));
  expect(width()).toBeGreaterThan(0);
  await page.press("Hide dock");
  expect(page.columns()).toEqual([]);
  expect(width()).toBe(0);
  const again = await page.reload();
  expect(again.columns()).toEqual([]);
  expect(screen.getByRole("button", { name: "Show dock" })).toBeDefined();
  await again.openPage("One");
  expect(again.columns()).toEqual([[TELEMETRY]]);
  expect(width()).toBeGreaterThan(0);
  expect(server.saves).toEqual([]);
});

test("an empty page offers to add widgets and Cancel leaves the page as it was", async () => {
  const server = settingsServer(ownPage([], { name: "Empty" }));
  const page = await openWorkspace(server);
  await page.press("Add widgets");
  expect(within(page.catalog()!).getByRole("button", { name: "Add Data" })).toBeDefined();
  await page.press("Cancel");
  expect(page.catalog()).toBeNull();
  expect(screen.getByRole("button", { name: "Add widgets" })).toBeDefined();
  expect(server.saves).toEqual([]);
});

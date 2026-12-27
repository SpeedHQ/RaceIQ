import { screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { AI, DATA, INSIGHTS, TELEMETRY, drag, openWorkspace, ownPage, setViewport, settingsServer, titleBar } from "../support/workspace-dock";

const two = () => settingsServer(ownPage([DATA, TELEMETRY], { name: "One", pages: [{ widths: {}, railWidth: null, docked: [INSIGHTS], order: [INSIGHTS], name: "Two" }] }));

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

test("a phone stacks the page's panels in order and switches pages without any resize edge", async () => {
  const page = await openWorkspace(two(), { width: 390 });
  expect(page.titleBars()).toEqual([DATA, TELEMETRY]);
  expect(within(page.section(DATA)!).getByText("Data")).toBeDefined();
  expect(page.toggles()).toEqual([AI]);
  expect(screen.queryAllByRole("separator")).toEqual([]);
  expect(screen.queryByRole("button", { name: "Hide dock" })).toBeNull();
  await page.openPage("Two");
  expect(page.titleBars()).toEqual([INSIGHTS]);
  expect(page.toggles()).toEqual([AI]);
  await page.press("AI Analysis");
  expect(page.titleBars()).toEqual([INSIGHTS, AI]);
  await page.press("AI Analysis");
  expect((await page.reload()).titleBars()).toEqual([INSIGHTS]);
});

test("the edges come back when the window widens and go again when it narrows", async () => {
  const page = await openWorkspace(two(), { width: 390 });
  setViewport(1440);
  await page.flush();
  expect(screen.getByRole("separator", { name: "Resize panels" })).toBeDefined();
  expect(page.columns()).toEqual([[DATA], [TELEMETRY]]);
  setViewport(390);
  await page.flush();
  expect(screen.queryAllByRole("separator")).toEqual([]);
  expect(page.titleBars()).toEqual([DATA, TELEMETRY]);
});

test("a phone cannot edit pages or drag panels, but can still name, order, delete and restore them", async () => {
  const server = two();
  const page = await openWorkspace(server, { width: 390 });
  for (const name of ["Edit dock", "New page", "Duplicate page"]) {
    const action = (await page.explain(name))!;
    expect(action.enabled).toBe(false);
    expect(action.text).toContain("Widen the window to edit pages.");
  }
  await drag(titleBar(TELEMETRY), titleBar(DATA));
  expect(page.titleBars()).toEqual([DATA, TELEMETRY]);
  expect(server.saves).toEqual([]);

  await page.run("Rename page");
  const name = screen.getByRole("textbox", { name: "Page name" });
  await page.user.clear(name);
  await page.user.type(name, "Phone{Enter}");
  await page.run("Move page right");
  expect(page.pageNames()).toEqual(["Two", "Phone"]);
  await page.run("Delete page");
  expect(page.pageNames()).toEqual(["Two"]);
  await page.press("Undo");
  expect(page.pageNames()).toEqual(["Two", "Phone"]);
  await page.run("Restore built-in pages");
  expect(page.pageNames()).toContain("Overview");
});

test("an empty page on a phone says to widen the window and offers no button", async () => {
  await openWorkspace(settingsServer(ownPage([], { name: "Empty" })), { width: 700 });
  expect(screen.getByText("Widen the window to edit pages.")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Add widgets" })).toBeNull();
});

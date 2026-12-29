import { fireEvent, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { DATA, EMPTY, KNOWN_PRESETS, PlainWorkspace, TELEMETRY, openWorkspace, ownPage, settingsServer } from "../support/workspace-dock";
import { replayDock } from "../support/workspace-session";

const dock = replayDock();
const content = <PlainWorkspace dock={dock} />;
const BUILT_IN = ["Overview", "Where time goes", "Car now", "Corner phases", "Balance", "Braking", "Traction"];

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

test("a new page opens in edit mode, saves with its number, answers its shortcut and can be deleted", async () => {
  const server = settingsServer(EMPTY);
  const page = await openWorkspace(server, { content });
  expect(page.pageNames()).toEqual(BUILT_IN);
  await page.run("New page");
  expect(page.activePage()).toBe("Page 8");
  expect(page.toggles()).toEqual([]);
  await page.press("Add Data");
  await page.press("Done");
  expect(server.saves).toHaveLength(1);
  expect(server.saved()).toMatchObject({ activePage: 7 });
  expect(server.saved()!.pages).toHaveLength(7);
  expect(server.saved()!.pages!.at(-1)).toMatchObject({ name: "Page 8", docked: [DATA] });
  expect(page.toggles()).toHaveLength(1);

  fireEvent.keyDown(document.body, { code: "Digit1", key: "1", altKey: true });
  await page.flush();
  expect(page.activePage()).toBe("Overview");
  expect(server.saved()!.activePage).toBe(0);
  expect(page.toggles()).toHaveLength(1);
  await page.openPage("Page 8");
  expect(page.columns()).toEqual([[DATA]]);

  const again = await page.reload({ freshBrowser: true });
  expect(again.activePage()).toBe("Page 8");
  expect(again.columns()).toEqual([[DATA]]);
  await again.run("Edit dock");
  await again.user.keyboard("{Escape}");
  expect(again.prompt()).toBeNull();
  expect(again.catalog()).toBeNull();
  await again.run("Delete page");
  expect(again.pageNames()).toEqual(BUILT_IN);
  expect(server.saved()!.pages).toHaveLength(6);
});

test("a built-in page keeps its name; a copy opens beside it and takes its own name and panels", async () => {
  const server = settingsServer(EMPTY);
  const page = await openWorkspace(server, { content });
  await page.openPage("Corner phases");
  expect((await page.explain("Rename page"))!.enabled).toBe(false);
  await page.user.dblClick(page.tab("Corner phases"));
  expect(screen.queryByRole("textbox", { name: "Page name" })).toBeNull();
  const original = page.columns();

  await page.run("Duplicate page");
  expect(page.pageNames().slice(3, 5)).toEqual(["Corner phases", "Corner phases copy"]);
  expect(page.activePage()).toBe("Corner phases copy");
  expect(page.columns()).toEqual(original);
  await page.run("Edit dock");
  await page.press("Remove Braking");
  await page.press("Done");
  await page.user.dblClick(page.tab("Corner phases copy"));
  const name = screen.getByRole("textbox", { name: "Page name" });
  await page.user.clear(name);
  await page.user.type(name, "My corners{Enter}");
  await page.flush();
  expect(page.pageNames().slice(3, 5)).toEqual(["Corner phases", "My corners"]);
  const saved = server.saved()!.pages![3]!;
  expect(saved.name).toBe("My corners");
  expect(saved.preset).toBeUndefined();
  expect(saved.docked!.toSorted()).toEqual(original.flat().filter((id) => !id.endsWith("braking")).toSorted());
  await page.openPage("Corner phases");
  expect(page.columns()).toEqual(original);
});

test("a deleted built-in page stays gone until Restore puts it back once", async () => {
  const server = settingsServer(EMPTY);
  const page = await openWorkspace(server, { content });
  expect(await page.explain("Restore built-in pages")).toBeUndefined();
  await page.openPage("Balance");
  await page.run("Delete page");
  expect(page.pageNames()).toEqual(BUILT_IN.filter((name) => name !== "Balance"));

  const again = await page.reload({ freshBrowser: true });
  expect(again.pageNames()).toEqual(BUILT_IN.filter((name) => name !== "Balance"));
  await again.openPage("Traction");
  await again.run("Restore built-in pages");
  expect(again.pageNames().toSorted()).toEqual(BUILT_IN.toSorted());
  expect(again.activePage()).toBe("Traction");
  expect(await again.explain("Restore built-in pages")).toBeUndefined();
});

test("Edit on a built-in page edits a copy: Cancel leaves nothing behind, Done keeps the copy", async () => {
  const server = settingsServer(EMPTY);
  const page = await openWorkspace(server, { content });
  const original = page.columns();
  await page.run("Edit dock");
  expect(page.activePage()).toBe("Overview copy");
  expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
  await page.press("Remove Data");
  await page.press("Cancel");
  await page.press("Discard");
  expect(page.pageNames()).toEqual(BUILT_IN);
  expect(page.activePage()).toBe("Overview");
  expect(page.columns()).toEqual(original);
  expect(server.saves).toEqual([]);

  await page.run("Edit dock");
  await page.press("Remove Data");
  await page.press("Done");
  const again = await page.reload({ freshBrowser: true });
  expect(again.activePage()).toBe("Overview copy");
  expect(again.section(DATA)).toBeNull();
  await again.openPage("Overview");
  expect(again.columns()).toEqual(original);
});

test("leaving an untouched new page asks nothing; a changed one asks and keeps or drops the page", async () => {
  const server = settingsServer(EMPTY);
  const page = await openWorkspace(server, { content });
  await page.run("New page");
  await page.user.keyboard("{Escape}");
  expect(page.prompt()).toBeNull();
  expect(page.pageNames()).toEqual(BUILT_IN);

  await page.run("New page");
  await page.press("Add Data");
  await page.user.keyboard("{Escape}");
  expect(page.prompt()).not.toBeNull();
  await page.press("Discard");
  expect(page.pageNames()).toEqual(BUILT_IN);
  expect(page.activePage()).toBe("Overview");
  expect(server.saves).toEqual([]);

  await page.run("New page");
  await page.press("Add Data");
  await page.press("Cancel");
  await page.press("Keep editing");
  await page.press("Done");
  expect((await page.reload({ freshBrowser: true })).activePage()).toBe("Page 8");
});

test("pages keep their names when others are deleted, and Escape leaves a name unchanged", async () => {
  const own = (name: string) => ({ widths: {}, railWidth: null, docked: [DATA], order: [DATA], name });
  const server = settingsServer(ownPage([TELEMETRY], { name: "First", pages: [own("Page 2"), own("Page 3")], activePage: 1 }));
  const page = await openWorkspace(server);
  await page.run("Delete page");
  expect(page.pageNames()).toEqual(["First", "Page 3"]);
  await page.openPage("Page 3");
  await page.run("Rename page");
  await page.user.type(screen.getByRole("textbox", { name: "Page name" }), "Other{Escape}");
  expect(page.pageNames()).toEqual(["First", "Page 3"]);
  expect((await page.reload({ freshBrowser: true })).pageNames()).toEqual(["First", "Page 3"]);
});

test("a built-in page the game does not have stays hidden and survives a save", async () => {
  const energy = { widths: {}, railWidth: null, preset: "hybrid" as const, docked: ["spectate-analytics-ers"] };
  const server = settingsServer(ownPage([TELEMETRY], { name: "Mine", knownPresets: KNOWN_PRESETS, pages: [energy], activePage: 0 }));
  const page = await openWorkspace(server, { content });
  expect(page.pageNames()).toEqual(["Mine"]);
  await page.run("Edit dock");
  await page.press("Add Data");
  await page.press("Done");
  expect(server.saved()!.pages).toMatchObject([energy]);
});

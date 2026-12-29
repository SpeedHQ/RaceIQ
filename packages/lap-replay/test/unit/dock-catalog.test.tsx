import { act, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { AI, EMPTY, INSIGHTS, PlainWorkspace, card, openWorkspace, ownPage, settingsServer, showsPreviews } from "../support/workspace-dock";
import { replayDock } from "../support/workspace-session";

const content = <PlainWorkspace dock={replayDock()} />;

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

async function openCatalog() {
  const page = await openWorkspace(settingsServer(ownPage([INSIGHTS])), { content });
  await page.run("Edit dock");
  const catalog = within(page.catalog()!);
  const search = catalog.getByRole("searchbox");
  const chips = () => within(catalog.getByRole("group", { name: "Widget categories" })).getAllByRole("button");
  return { page, catalog, search, chips, chip: (name: string) => chips().find((item) => item.textContent!.startsWith(name))!, headings: () => catalog.queryAllByRole("heading", { level: 3 }).map((heading) => heading.textContent) };
}

test("the catalog groups what can be added, filters by category and finds widgets by name", async () => {
  const { page, catalog, search, chips, chip, headings } = await openCatalog();
  const everything = headings();
  expect(everything[0]).toBe("Basics");
  expect(everything).toHaveLength(6);
  expect(chips().map((item) => item.textContent!.replace(/\d+$/, ""))).toEqual(["All", ...everything] as string[]);
  const all = page.cards();
  expect(all).not.toContain(AI);
  expect(all).not.toContain(INSIGHTS);
  expect(chip("All").textContent).toBe(`All${all.length}`);

  await page.user.click(chip("Basics"));
  expect(headings()).toEqual(["Basics"]);
  expect(chip("Basics").getAttribute("aria-pressed")).toBe("true");
  expect(chip("All").getAttribute("aria-pressed")).toBe("false");
  expect(chip("Basics").textContent).toBe(`Basics${page.cards().length}`);
  await page.user.click(chip("All"));
  expect(headings()).toEqual(everything);

  await page.user.type(search, "g-g");
  expect(page.cards()).toEqual(["spectate-segment-gg"]);
  expect(chip("All").textContent).toBe("All1");
  await page.user.clear(search);
  await page.user.type(search, "zzzz");
  expect(page.cards()).toEqual([]);
  expect(catalog.getByRole("status").textContent).toBe("No widgets match your search.");
  await page.user.clear(search);
  expect(page.cards()).toEqual(all);
});

test("the keyboard adds widgets one after another without leaving the catalog", async () => {
  const { page, search } = await openCatalog();
  await waitFor(() => expect(document.activeElement).toBe(search));
  const first = page.cards()[0]!, next = page.cards()[1]!;
  const button = document.querySelector<HTMLElement>(`[data-dock-add="${first}"]`)!;
  const label = button.getAttribute("aria-label")!.replace("Add ", "");
  button.focus();
  await page.user.keyboard("{Enter}");
  await page.flush();
  expect(page.section(first)).not.toBeNull();
  expect(screen.getByText(`Added ${label}`)).toBeDefined();
  expect(document.activeElement).toBe(document.querySelector<HTMLElement>(`[data-dock-add="${next}"]`));
});

test("a card draws its widget once it is on screen", async () => {
  const onScreen = showsPreviews();
  const page = await openWorkspace(settingsServer(ownPage([INSIGHTS])));
  await page.run("Edit dock");
  expect(screen.queryByText("Data content")).toBeNull();
  onScreen();
  expect(screen.getByText("Data content")).toBeDefined();
});

test("a preview in the catalog follows the replay cursor", async () => {
  const onScreen = showsPreviews();
  const dock = replayDock();
  const page = await openWorkspace(settingsServer(ownPage([INSIGHTS])), { content: <PlainWorkspace dock={dock} /> });
  await page.run("Edit dock");
  onScreen();
  const throttle = () => card("spectate-live-inputs").querySelector('[data-live-meter="Throttle"] [data-live-value="a"]')!.textContent;
  act(() => dock.controller.scrub(0.5));
  expect(throttle()).toBe("0%");
  act(() => dock.controller.scrub(2));
  expect(throttle()).toBe("47%");
});

const ERS = { "fuel.ers-deployed": (index: number) => index * 1000, "fuel.ers-store-energy": (index: number) => 4_000_000 - index * 1000 };

test("only F1 offers the Energy page and the ERS widget", async () => {
  const forza = await openWorkspace(settingsServer(EMPTY), { content });
  expect(forza.pageNames()).not.toContain("Energy");
  await forza.run("Edit dock");
  expect(forza.cards()).not.toContain("spectate-analytics-ers");
  forza.unmount();
  localStorage.clear();

  const f1 = await openWorkspace(settingsServer(EMPTY), { content: <PlainWorkspace dock={replayDock({ gameId: "f1-2025", channels: ERS })} /> });
  expect(f1.pageNames()).toEqual(["Overview", "Where time goes", "Car now", "Corner phases", "Balance", "Braking", "Traction", "Energy"]);
  await f1.openPage("Energy");
  expect(f1.columns().flat()).toContain("spectate-analytics-ers");
});

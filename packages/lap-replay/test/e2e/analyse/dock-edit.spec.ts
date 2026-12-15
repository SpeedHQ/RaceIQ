import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { resetPanelLayouts, savedPanelLayout } from "../../support/panel-layouts";
import { actionsMenu } from "../../support/dock-actions";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

const KEY = "spectate-panel-width";
const braking = "spectate-analytics-braking", throttle = "spectate-analytics-throttle", grip = "spectate-analytics-grip";
const telemetry = "spectate-telemetry-panel", insights = "spectate-insights-panel", ai = "spectate-ai-panel";
const BUILTIN = ["Overview", "Time loss", "Car now", "Section", "Corner phases", "Balance", "Braking", "Traction"];
const LIMIT_REASON = "The dock holds up to 20 pages. Delete a page to add another.";
const NARROW_REASON = "Widen the window to edit pages.";
const KNOWN_PRESETS = ["classic", "basics", "current", "segment", "corners", "car", "braking", "traction", "hybrid"];

const aiToggle = (page: Page) => page.locator(`[data-panel-toggle="${ai}"]`);
const section = (page: Page, id: string) => page.locator(`section#${id}`);
const titlebar = (page: Page, id: string) => page.locator(`[data-panel-titlebar="${id}"]`);
const box = async (locator: Locator) => (await locator.boundingBox())!;

async function expectDocked(page: Page, id: string) {
  await expect(section(page, id)).toBeVisible();
  await expect(titlebar(page, id)).toBeVisible();
  await expect(titlebar(page, id)).toContainText(/\S/);
  await expect.poll(async () => {
    const [outer, bar] = [await box(section(page, id)), await box(titlebar(page, id))];
    return bar.x >= outer.x - 1 && bar.y >= outer.y - 1 && bar.x + bar.width <= outer.x + outer.width + 1 && bar.y + bar.height <= outer.y + outer.height + 1;
  }).toBe(true);
}

async function expectOnlyAiToggle(page: Page) {
  expect(await page.locator("[data-panel-toggle]").evaluateAll((items) => items.map((item) => item.getAttribute("data-panel-toggle")))).toEqual([ai]);
}

async function dragTitlebar(page: Page, id: string, to: { x: number; y: number }) {
  const bar = await box(titlebar(page, id));
  await page.mouse.move(bar.x + Math.min(24, bar.width / 4), bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}
const card = (page: Page, id: string) => page.locator(`[data-dock-card="${id}"]`);
const cardAdd = (page: Page, id: string) => page.locator(`[data-dock-add="${id}"]`);
const catalog = (page: Page) => page.locator("[data-dock-catalog]");
const drawer = (page: Page) => page.locator("[data-dock-drawer]");
const discardPrompt = (page: Page) => page.locator("[data-dock-discard]");
const undoNotice = (page: Page) => page.locator("[data-dock-page-undo]");
const pageTabs = (page: Page) => page.locator("[data-dock-pages] [data-dock-page]");
const activeTab = (page: Page) => page.locator('[data-dock-pages] [data-dock-page][aria-pressed="true"]');
const menuItem = (page: Page, name: RegExp) => page.getByRole("menuitem", { name });
const columns = (page: Page) => page.locator("[data-spectate-workspace] [data-panel-column]").evaluateAll((items) =>
  items.map((column) => [...column.querySelectorAll(":scope > [data-panel-drop] > section")].map((section) => section.id)));

async function runAction(page: Page, name: RegExp) {
  await actionsMenu(page).click();
  await menuItem(page, name).click();
}

async function startEdit(page: Page) {
  await runAction(page, /^Edit dock/);
  await expect(drawer(page)).toBeVisible();
}

async function finishEdit(page: Page) {
  await page.locator("[data-dock-done]").click();
  await expect(drawer(page)).toHaveCount(0);
}

async function openSpectate(page: Page, request: APIRequestContext, width = 1600) {
  await page.setViewportSize({ width, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  const url = `/fm23/compare?${compareQuery(pair)}&view=spectate`;
  await page.goto(url);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(actionsMenu(page)).toBeVisible();
  return url;
}

async function dragTab(page: Page, from: number, to: number) {
  const [start, end] = [await box(pageButton(page, from)), await box(pageButton(page, to))];
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 });
  await page.mouse.up();
}

test("Edit dock adds, removes, saves on Done and discards on Esc", async ({ page, request, browser, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  const url = `/fm23/compare?${compareQuery(pair)}&view=spectate`;
  const settingsWrites: string[] = [];
  page.on("request", (req) => { if (req.method() === "PUT" && req.url().includes("/api/settings")) settingsWrites.push(req.url()); });
  const aiRequests: string[] = [];
  page.on("request", (req) => { if (/\/api\/.*analy/i.test(req.url())) aiRequests.push(req.url()); });

  // 1-2
  await page.goto(url);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(actionsMenu(page)).toBeVisible();
  const initial = await savedPanelLayout(request, KEY);
  expect(initial).not.toHaveProperty("docked");
  for (const id of [braking, throttle, grip]) await expect(section(page, id)).toHaveCount(0);

  // AC24, AC25: only AI has a header toggle; every docked panel shows a section and a labelled title bar.
  await expectOnlyAiToggle(page);
  const dockedIds = (await columns(page)).flat();
  expect(dockedIds.length).toBeGreaterThan(1);
  for (const id of dockedIds) await expectDocked(page, id);

  // AC26: outside edit mode a title bar drag changes nothing.
  const stillColumns = await columns(page);
  const lower = await box(section(page, dockedIds.at(-1)!));
  await dragTitlebar(page, dockedIds[0]!, { x: lower.x + lower.width / 2, y: lower.y + lower.height * 0.8 });
  expect(await columns(page)).toEqual(stillColumns);
  expect(settingsWrites).toEqual([]);

  // 3: Duplicate makes an editable copy that opens outside edit mode; Edit dock then edits the copy in place.
  await runAction(page, /^Duplicate page/);
  await expect(pageButton(page, 1)).toHaveAttribute("aria-pressed", "true");
  await expect(drawer(page)).toHaveCount(0);
  await expect.poll(async () => ((await savedPanelLayout(request, KEY)) as Paged).activePage).toBe(1);
  const duplicated = await savedPanelLayout(request, KEY);
  await startEdit(page);
  await expect(catalog(page)).toBeVisible();
  await expect(card(page, braking)).toBeVisible();
  await expect(card(page, telemetry)).toHaveCount(0);

  // 4
  const preview = card(page, braking).locator("[data-dock-preview]");
  // Previews render only while on screen, and section stats sit below the live and segment groups.
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toBeVisible();
  await expect.poll(async () => (await preview.innerText()).trim()).not.toBe("");
  const before = await preview.innerText();
  await page.getByRole("slider", { name: "Replay position", exact: true }).press("End");
  await expect.poll(() => preview.innerText()).not.toBe(before);

  // 5
  await cardAdd(page, braking).click();
  await expectDocked(page, braking);
  await expect(card(page, braking)).toHaveCount(0);

  // 6
  await expectDocked(page, telemetry);
  await section(page, telemetry).scrollIntoViewIfNeeded();
  await card(page, throttle).scrollIntoViewIfNeeded();
  await expect(card(page, throttle)).toBeVisible();
  const stableBox = async (locator: Locator) => {
    let last = "";
    await expect.poll(async () => {
      const current = JSON.stringify(await locator.boundingBox());
      const settled = current === last;
      last = current;
      return settled;
    }).toBe(true);
    return box(locator);
  };
  const throttleBox = await stableBox(card(page, throttle));
  const target = await stableBox(section(page, telemetry));
  const destination = { x: target.x + target.width / 2, y: target.y + target.height * 0.8 };
  await page.mouse.move(throttleBox.x + throttleBox.width / 2, throttleBox.y + throttleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x, destination.y, { steps: 10 });
  await page.mouse.move(destination.x, destination.y + 1);
  await expect(page.locator(`[data-panel-drop="${telemetry}"] [data-panel-drop-indicator="below"]`)).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await columns(page)).find((column) => column.includes(telemetry))).toEqual([telemetry, throttle]);

  // 7
  await page.locator(`[data-dock-remove="${insights}"]`).click();
  await expect(section(page, insights)).toHaveCount(0);
  await expect(card(page, insights)).toBeVisible();

  // 8
  expect(await savedPanelLayout(request, KEY)).toEqual(duplicated);

  // 9
  await finishEdit(page);
  await expect(catalog(page)).toHaveCount(0);
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.[0]?.docked).toEqual(expect.arrayContaining([braking, throttle]));
  const saved = (await savedPanelLayout(request, KEY)) as Paged;
  expect(saved.pages![0]!.docked).not.toContain(insights);
  expect(saved.activePage).toBe(1);

  // 10
  const fresh = await browser.newContext({ baseURL, viewport: { width: 1600, height: 1000 } });
  try {
    const other = await fresh.newPage();
    await other.goto(url);
    await expect(other.locator("[data-spectate-workspace]")).toBeVisible();
    await expectDocked(other, braking);
    await expectDocked(other, throttle);
    await expect(section(other, insights)).toHaveCount(0);
  } finally {
    await fresh.close();
  }

  // 11: Esc after a change asks first; Discard restores the saved layout and writes nothing.
  const committed = await savedPanelLayout(request, KEY);
  settingsWrites.length = 0;
  await startEdit(page);
  await cardAdd(page, grip).click();
  await expectDocked(page, grip);
  await page.keyboard.press("Escape");
  await expect(discardPrompt(page)).toBeVisible();
  await page.locator("[data-dock-discard-confirm]").click();
  await expect(catalog(page)).toHaveCount(0);
  await expect(section(page, grip)).toHaveCount(0);
  expect(await savedPanelLayout(request, KEY)).toEqual(committed);
  expect(settingsWrites).toEqual([]);

  // 12
  await startEdit(page);
  await expect(card(page, ai)).toHaveCount(0);
  await expect(page.locator(`[data-dock-remove="${ai}"]`)).toHaveCount(0);
  await expect(aiToggle(page)).toHaveCount(0);
  expect(aiRequests).toEqual([]);
});

const pageButton = (page: Page, index: number) => page.locator(`[data-dock-pages] [data-dock-page="${index}"]`);
type Paged = { pages?: { docked?: string[]; name?: string; preset?: string }[]; activePage?: number };

test("Dock pages: add, persist, switch, delete and discard", async ({ page, request, browser, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  const url = `/fm23/compare?${compareQuery(pair)}&view=spectate`;

  await page.goto(url);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(pageTabs(page)).toHaveText(BUILTIN);
  await expect(pageButton(page, 0)).toHaveAttribute("aria-pressed", "true");

  // 1
  await runAction(page, /^New page/);
  await expect(catalog(page)).toBeVisible();
  await expect(pageButton(page, 8)).toHaveText("Page 9");
  await expect(pageButton(page, 8)).toHaveAttribute("aria-pressed", "true");
  await cardAdd(page, braking).click();
  await expectDocked(page, braking);
  await finishEdit(page);
  await expect(catalog(page)).toHaveCount(0);

  // 2
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.length).toBe(8);
  const saved = await savedPanelLayout(request, KEY) as Paged;
  expect(saved.pages!.at(-1)!.docked).toContain(braking);
  expect(saved.pages!.at(-1)!.name).toBe("Page 9");
  expect(saved.activePage).toBe(saved.pages!.length);
  await expect(aiToggle(page)).toBeVisible();

  // 3
  await page.keyboard.press("Alt+1");
  await expect(pageButton(page, 0)).toHaveAttribute("aria-pressed", "true");
  await expect(section(page, braking)).toHaveCount(0);
  await expect(aiToggle(page)).toBeVisible();
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).activePage).toBe(0);
  await pageButton(page, 8).click();
  await expectDocked(page, braking);
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).activePage).toBe(8);

  // 4
  const fresh = await browser.newContext({ baseURL, viewport: { width: 1600, height: 1000 } });
  try {
    const other = await fresh.newPage();
    await other.goto(url);
    await expect(other.locator("[data-spectate-workspace]")).toBeVisible();
    await expect(pageTabs(other)).toHaveCount(9);
    await expect(pageButton(other, 8)).toHaveAttribute("aria-pressed", "true");
    await expectDocked(other, braking);
  } finally {
    await fresh.close();
  }

  // 5: the catalog never offers AI; Esc with no change closes edit mode at once; Delete removes the open page and saves.
  await startEdit(page);
  await expect(card(page, ai)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(discardPrompt(page)).toHaveCount(0);
  await runAction(page, /^Delete page/);
  await expect(pageButton(page, 8)).toHaveCount(0);
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.length).toBe(7);

  // 6
  for (let index = 0; index < 6; index++) {
    await pageButton(page, index).click();
    await expect(aiToggle(page)).toBeVisible();
    await expect(page.locator(`[data-dock-remove="${ai}"]`)).toHaveCount(0);
  }
});

test("Built-in pages cannot be renamed; copies are renamed, edited alone, and deleted built-ins restored", async ({ page, request }) => {
  await openSpectate(page, request);
  const tabs = pageTabs(page);
  type Saved = { pages?: { preset?: string; docked?: string[]; name?: string }[] };
  const presetsSaved = async () => ((await savedPanelLayout(request, KEY)) as Saved).pages?.map((entry) => entry.preset);

  await pageButton(page, 4).click();
  await actionsMenu(page).click();
  await expect(menuItem(page, /^Rename page/)).toHaveAttribute("aria-disabled", "true");
  await expect(menuItem(page, /^Edit dock/)).not.toHaveAttribute("aria-disabled", "true");
  await expect(menuItem(page, /^Duplicate page/)).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await pageButton(page, 4).dblclick();
  await expect(page.locator("[data-dock-page-name]")).toHaveCount(0);
  await expect(drawer(page)).toHaveCount(0);
  const cornersPanels = await page.locator("[data-spectate-workspace] [data-panel-header]").evaluateAll((items) => items.map((item) => item.getAttribute("data-panel-header")));
  expect(cornersPanels.length).toBeGreaterThan(1);

  await runAction(page, /^Duplicate page/);
  await expect(tabs).toHaveText(["Overview", "Time loss", "Car now", "Section", "Corner phases", "Corner phases copy", "Balance", "Braking", "Traction"]);
  await expect(pageButton(page, 5)).toHaveAttribute("aria-pressed", "true");
  await expect(drawer(page)).toHaveCount(0);
  await startEdit(page);
  await page.locator(`[data-dock-remove="${cornersPanels[0]}"]`).click();
  await expect(section(page, cornersPanels[0]!)).toHaveCount(0);
  await finishEdit(page);

  await pageButton(page, 5).dblclick();
  const rename = page.locator("[data-dock-page-name]");
  await expect(rename).toBeFocused();
  await rename.fill("My corners");
  await rename.press("Enter");
  await expect(rename).toHaveCount(0);
  await expect(tabs).toHaveText(["Overview", "Time loss", "Car now", "Section", "Corner phases", "My corners", "Balance", "Braking", "Traction"]);
  await expect(pageButton(page, 5)).toHaveAttribute("aria-pressed", "true");
  await expect(aiToggle(page)).toBeVisible();
  await expect.poll(async () => ((await savedPanelLayout(request, KEY)) as Saved).pages?.[4]?.name).toBe("My corners");
  const copy = ((await savedPanelLayout(request, KEY)) as Saved).pages![4]!;
  expect(copy.preset).toBeUndefined();
  expect(copy.docked).toEqual(expect.arrayContaining(cornersPanels.slice(1)));
  expect(copy.docked).not.toContain(cornersPanels[0]);
  await pageButton(page, 4).click();
  await expect(section(page, cornersPanels[0]!)).toBeVisible();

  await runAction(page, /^Delete page/);
  await expect(tabs).toHaveText(["Overview", "Time loss", "Car now", "Section", "My corners", "Balance", "Braking", "Traction"]);
  await expect.poll(async () => (await presetsSaved())?.includes("corners")).toBe(false);

  await page.reload();
  await expect(tabs).toHaveText(["Overview", "Time loss", "Car now", "Section", "My corners", "Balance", "Braking", "Traction"]);
  await runAction(page, /^Restore built-in pages/);
  await expect(tabs).toHaveCount(9);
  await expect(tabs.filter({ hasText: "Corner phases" })).toHaveCount(1);
  await expect(tabs.filter({ hasText: "My corners" })).toHaveCount(1);
  await expect.poll(async () => (await presetsSaved())?.includes("corners")).toBe(true);
  await actionsMenu(page).click();
  await expect(menuItem(page, /^Restore built-in pages/)).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("Page-delete undo notice times out after 10 s, pauses while hovered, and the deletion persists", async ({ page, request }) => {
  await page.clock.install();
  await openSpectate(page, request);
  const tabs = pageTabs(page);
  await expect(tabs).toHaveCount(8);

  await runAction(page, /^Duplicate page/);
  await expect(tabs).toHaveCount(9);
  await runAction(page, /^Delete page/);
  await expect(tabs).toHaveCount(8);
  await expect(undoNotice(page)).toBeVisible();
  await expect(page.locator("[data-dock-page-undo-action]")).toBeVisible();

  await page.clock.fastForward(9_000);
  await expect(undoNotice(page)).toBeVisible();
  await page.clock.fastForward(1_500);
  await expect(undoNotice(page)).toHaveCount(0);

  await runAction(page, /^Duplicate page/);
  await expect(tabs).toHaveCount(9);
  await runAction(page, /^Delete page/);
  await expect(tabs).toHaveCount(8);
  await expect(undoNotice(page)).toBeVisible();
  await undoNotice(page).hover();
  await page.clock.fastForward(30_000);
  await expect(undoNotice(page)).toBeVisible();

  await page.mouse.move(5, 5);
  await page.clock.fastForward(9_000);
  await expect(undoNotice(page)).toBeVisible();
  await page.clock.fastForward(1_500);
  await expect(undoNotice(page)).toHaveCount(0);

  await expect(tabs).toHaveCount(8);
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.length).toBe(7);
  await page.reload();
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(tabs).toHaveCount(8);
});

test("Pages API keeps at most 19 pages beside the first and keeps legacy layouts unchanged", async ({ request }) => {
  const put = (key: string, data: unknown) => request.put(`/api/settings/panel-layouts/${key}`, { data });
  const many = Array.from({ length: 25 }, (_, index) => ({ widths: {}, railWidth: null, docked: [`p${index}`] }));
  expect((await put(KEY, { widths: {}, railWidth: null, pages: many, activePage: 2 })).ok()).toBe(true);
  const saved = await savedPanelLayout(request, KEY) as Paged;
  expect(saved.pages).toHaveLength(19);
  expect((await savedPanelLayout(request, "replay-panel-width"))).toEqual({ widths: {}, railWidth: null });

  const legacy = { widths: { [telemetry]: 420 }, railWidth: 600 };
  expect((await put(KEY, legacy)).ok()).toBe(true);
  const back = await savedPanelLayout(request, KEY) as Record<string, unknown>;
  expect(back).toEqual(legacy);
  for (const field of ["pages", "activePage", "preset"]) expect(back).not.toHaveProperty(field);
});

test("Docked widget shows live Now values and running So far values", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await runAction(page, /^Duplicate page/);
  await startEdit(page);
  await cardAdd(page, grip).click();
  await finishEdit(page);
  await expect(catalog(page)).toHaveCount(0);

  const widget = page.locator(`section#${grip}`);
  const live = widget.locator("[data-analytics-live] [data-analytics-value=\"a\"]");
  const soFar = widget.locator("[data-analytics-row] [data-analytics-value=\"a\"]");
  await expect(live.first()).toBeVisible();
  const slider = page.getByRole("slider", { name: "Replay position", exact: true });
  await slider.focus();
  await slider.press("Home");
  const liveSeen = new Set<string>(), soFarSeen = new Set<string>();
  for (let step = 0; step < 10; step++) {
    for (let press = 0; press < 20; press++) await slider.press("ArrowRight");
    liveSeen.add((await live.allInnerTexts()).join("|"));
    soFarSeen.add((await soFar.allInnerTexts()).join("|"));
  }
  expect(liveSeen.size).toBeGreaterThan(1);
  expect(soFarSeen.size).toBeGreaterThan(1);
});

const liveInputs = "spectate-live-inputs", ggPlot = "spectate-segment-gg";

test("Segment plots hold still inside a segment while live widgets follow the cursor", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await pageButton(page, 3).click();
  await expectDocked(page, ggPlot);
  await runAction(page, /^Duplicate page/);
  await expect(pageButton(page, 4)).toHaveAttribute("aria-pressed", "true");
  await startEdit(page);
  await cardAdd(page, liveInputs).click();
  await finishEdit(page);
  await expect(catalog(page)).toHaveCount(0);
  await expectDocked(page, liveInputs);

  const plot = section(page, ggPlot).locator("[data-dock-segment-widget]");
  const scope = section(page, ggPlot).locator("[data-widget-scope]");
  const live = section(page, liveInputs).locator("[data-live-value=\"a\"]");
  const slider = page.getByRole("slider", { name: "Replay position", exact: true });
  await slider.focus();
  const duration = Number(await slider.getAttribute("max"));
  const steps: { scope: string; points: string; live: string }[] = [];
  const record = async () => steps.push({ scope: await scope.innerText(), points: (await plot.getAttribute("data-segment-points"))!, live: (await live.allInnerTexts()).join("|") });
  for (let step = 1; step < 10; step++) {
    await slider.fill(String(duration * step / 10));
    await slider.focus();
    await record();
    // 0.2 s further on: same segment, a different packet.
    for (let press = 0; press < 200; press++) await slider.press("ArrowRight");
    await record();
  }
  const pointsByScope = new Map<string, Set<string>>();
  for (const { scope: name, points } of steps) pointsByScope.set(name, (pointsByScope.get(name) ?? new Set()).add(points));
  for (const points of pointsByScope.values()) expect(points.size).toBe(1);
  expect(pointsByScope.size).toBeGreaterThan(1);
  expect(new Set(steps.map((entry) => entry.points)).size).toBeGreaterThan(1);
  expect(new Set(steps.map((entry) => entry.live)).size).toBeGreaterThan(1);
});

test("Catalog groups widgets by category, filters by category and searches by name", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await runAction(page, /^Duplicate page/);
  await startEdit(page);
  await expect(catalog(page)).toBeVisible();
  // Motion-only telemetry loads first; plots join the catalog once the full recording arrives.
  await expect(catalog(page).locator("[data-dock-category=\"plots\"]")).toBeVisible();
  const sections = catalog(page).locator("[data-dock-category-section]");
  const order = await sections.evaluateAll((items) => items.map((item) => item.getAttribute("data-dock-category-section")));
  expect(order).toEqual(["basics", "live", "plots", "traces", "stats", "panels"].filter((category) => order.includes(category)));
  expect(order).toEqual(expect.arrayContaining(["live", "plots", "stats"]));

  await catalog(page).locator("[data-dock-category=\"plots\"]").click();
  await expect(catalog(page).locator("[data-dock-category=\"plots\"]")).toHaveAttribute("aria-pressed", "true");
  await expect(sections).toHaveCount(1);
  expect(new Set(await catalog(page).locator("[data-dock-card]").evaluateAll((items) => items.map((item) => item.getAttribute("data-dock-card-category"))))).toEqual(new Set(["plots"]));

  await catalog(page).locator("[data-dock-category=\"all\"]").click();
  await catalog(page).locator("[data-dock-search]").fill("g-g");
  await expect(catalog(page).locator("[data-dock-card]")).toHaveCount(1);
  await expect(card(page, ggPlot)).toBeVisible();
  await catalog(page).locator("[data-dock-search]").fill("zzzz");
  await expect(catalog(page).getByRole("status")).toBeVisible();
  await catalog(page).locator("[data-dock-search]").fill("");
  await expect(sections).toHaveCount(order.length);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
});

test("Edit dock is disabled with the widen-the-window reason on narrow viewports", async ({ page, request }) => {
  await openSpectate(page, request, 700);
  await actionsMenu(page).click();
  const edit = menuItem(page, /^Edit dock/);
  await expect(edit).toHaveAttribute("aria-disabled", "true");
  await expect(edit).toContainText(NARROW_REASON);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
});

const ers = "spectate-analytics-ers";

test("E6a: Forza strip has Overview and the six shared pages, and no ERS widget", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(pageTabs(page)).toHaveText(BUILTIN);
  await runAction(page, /^Duplicate page/);
  await startEdit(page);
  await expect(catalog(page)).toBeVisible();
  await expect(card(page, ers)).toHaveCount(0);
  await expect(card(page, grip)).toBeVisible();
});

test("E6b: F1 strip adds Hybrid, which docks the ERS widget", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "f1-2025").catch(() => null);
  test.skip(!pair, "seeded data has no F1 25 lap pair");
  await page.goto(`/f125/compare?${compareQuery(pair!)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(pageTabs(page)).toHaveText([...BUILTIN, "Energy"]);
  await page.getByRole("button", { name: "Energy", exact: true }).click();
  await expectDocked(page, ers);
});

test("E6c: a saved Hybrid page is hidden on Forza but survives a save", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const put = await request.put(`/api/settings/panel-layouts/${KEY}`, {
    data: { widths: {}, railWidth: null, knownPresets: ["basics", "current", "segment", "corners", "car", "braking", "traction", "hybrid"], pages: [{ preset: "hybrid", docked: [ers], widths: {}, railWidth: null }] },
  });
  expect(put.ok()).toBe(true);
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(page.getByRole("button", { name: "Energy", exact: true })).toHaveCount(0);
  await expect(pageTabs(page)).toHaveCount(1);

  await runAction(page, /^Duplicate page/);
  await startEdit(page);
  await cardAdd(page, grip).click();
  await finishEdit(page);
  await expect(catalog(page)).toHaveCount(0);
  await expect.poll(async () => ((await savedPanelLayout(request, KEY)) as Paged).pages?.[0]?.docked ?? []).toContain(grip);
  const saved = await savedPanelLayout(request, KEY) as { pages?: { preset?: string; docked?: string[] }[] };
  expect(saved.pages?.some((entry) => entry.preset === "hybrid" && entry.docked?.includes(ers))).toBe(true);
});

test("E7: AI toggle is the rightmost header control, closed AI adds no width, open AI sits at the right edge", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  const workspace = page.locator("[data-spectate-workspace]");
  await expect(workspace).toBeVisible();
  const rail = workspace.locator("[data-panel-rail]");
  const right = async (locator: Locator) => { const b = await box(locator); return b.x + b.width; };
  const rightmost = async () => {
    const rights = await page.locator("[data-dock-actions], [data-dock-pages] [data-dock-page]").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().right));
    const aiRight = await right(aiToggle(page));
    for (const value of rights) expect(aiRight).toBeGreaterThanOrEqual(value - 1);
  };
  if (await aiToggle(page).getAttribute("aria-pressed") === "true") await aiToggle(page).click();
  await expect(aiToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expectOnlyAiToggle(page);
  await rightmost();
  // AC27: a closed AI panel adds no width.
  await expect(section(page, ai)).toHaveCount(0);
  expect(Math.abs(await right(rail) - await right(workspace))).toBeLessThanOrEqual(1);
  await aiToggle(page).click();
  await expect(aiToggle(page)).toHaveAttribute("aria-pressed", "true");
  await rightmost();
  await expectDocked(page, ai);
  expect(Math.abs(await right(section(page, ai)) - await right(workspace))).toBeLessThanOrEqual(1);
  expect((await box(section(page, ai))).x).toBeGreaterThanOrEqual(await right(rail) - 1);
  const look = (selector: string) => page.locator(selector).evaluate((el) => { const style = getComputedStyle(el); return `${style.borderColor}|${style.backgroundColor}`; });
  expect(await look(`[data-panel-toggle="${ai}"]`)).not.toBe(await look('[data-dock-page="0"]'));
});

test("Hiding the dock gives the scene the full width and survives reload", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  const workspace = page.locator("[data-spectate-workspace]");
  const scene = workspace.locator(":scope > div > main");
  const toggle = page.locator("[data-dock-toggle]");
  await expectDocked(page, telemetry);
  const workspaceWidth = (await box(workspace)).width;
  expect((await box(scene)).width).toBeLessThan(workspaceWidth - 100);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(section(page, telemetry)).toHaveCount(0);
  await expect.poll(async () => workspaceWidth - (await box(scene)).width).toBeLessThanOrEqual(1);

  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(section(page, telemetry)).toHaveCount(0);
  await expect.poll(async () => workspaceWidth - (await box(scene)).width).toBeLessThanOrEqual(1);

  await pageButton(page, 0).click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expectDocked(page, telemetry);
});

test("E8-1: Edit dock on a built-in page edits a copy; Cancel leaves the layout, Done keeps the copy", async ({ page, request }) => {
  await openSpectate(page, request);
  const tabs = pageTabs(page);
  await expect(tabs).toHaveText(BUILTIN);
  const builtInPanels = await page.locator("[data-spectate-workspace] [data-panel-header]").evaluateAll((items) => items.map((item) => item.getAttribute("data-panel-header")));
  const initial = await savedPanelLayout(request, KEY);
  const settingsWrites: string[] = [];
  page.on("request", (req) => { if (req.method() === "PUT" && req.url().includes("/api/settings")) settingsWrites.push(req.url()); });

  await startEdit(page);
  await expect(tabs).toHaveText(["Overview", "Overview copy", ...BUILTIN.slice(1)]);
  await expect(pageButton(page, 1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-dock-done]")).toHaveCount(1);
  await expect(page.locator("[data-dock-cancel]")).toHaveCount(1);
  await expect(actionsMenu(page)).toHaveCount(0);
  await cardAdd(page, braking).click();
  await expectDocked(page, braking);
  await page.locator("[data-dock-cancel]").click();
  await expect(discardPrompt(page)).toBeVisible();
  await page.locator("[data-dock-discard-confirm]").click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(tabs).toHaveText(BUILTIN);
  await expect(pageButton(page, 0)).toHaveAttribute("aria-pressed", "true");
  await expect(section(page, braking)).toHaveCount(0);
  expect(await savedPanelLayout(request, KEY)).toEqual(initial);
  expect(settingsWrites).toEqual([]);

  await startEdit(page);
  await cardAdd(page, braking).click();
  await expectDocked(page, braking);
  await finishEdit(page);
  await expect(tabs).toHaveText(["Overview", "Overview copy", ...BUILTIN.slice(1)]);
  await expect(pageButton(page, 1)).toHaveAttribute("aria-pressed", "true");
  await pageButton(page, 0).click();
  await expect(section(page, braking)).toHaveCount(0);
  await expect.poll(() => page.locator("[data-spectate-workspace] [data-panel-header]").evaluateAll((items) => items.map((item) => item.getAttribute("data-panel-header")))).toEqual(builtInPanels);

  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.[0]?.docked).toContain(braking);
  await page.reload();
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(tabs).toHaveText(["Overview", "Overview copy", ...BUILTIN.slice(1)]);
  await pageButton(page, 1).click();
  await expectDocked(page, braking);
});

test("E8-2: Esc or Cancel asks before discarding changes; a new page exists only after Done", async ({ page, request }) => {
  await openSpectate(page, request);
  const tabs = pageTabs(page);
  const initial = await savedPanelLayout(request, KEY);
  const cancel = page.locator("[data-dock-cancel]");
  const keep = page.locator("[data-dock-discard-keep]");

  await runAction(page, /^New page/);
  await expect(drawer(page)).toBeVisible();
  await expect(tabs).toHaveCount(9);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(discardPrompt(page)).toHaveCount(0);
  await expect(tabs).toHaveText(BUILTIN);
  expect(await savedPanelLayout(request, KEY)).toEqual(initial);

  await runAction(page, /^New page/);
  await cardAdd(page, braking).click();
  await expect(page.locator("[data-dock-status]")).toHaveText(/^Added /);
  await expectDocked(page, braking);
  await page.keyboard.press("Escape");
  await expect(discardPrompt(page)).toBeVisible();
  await expect(discardPrompt(page)).toHaveAttribute("role", "alertdialog");
  await expect(keep).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(discardPrompt(page)).toHaveCount(0);
  await expect(cancel).toBeFocused();
  await expectDocked(page, braking);
  await cancel.click();
  await expect(keep).toBeFocused();
  await page.locator("[data-dock-discard-confirm]").click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(tabs).toHaveText(BUILTIN);
  await expect(section(page, braking)).toHaveCount(0);
  expect(await savedPanelLayout(request, KEY)).toEqual(initial);

  await runAction(page, /^New page/);
  await cardAdd(page, braking).click();
  await page.keyboard.press("Escape");
  await expect(discardPrompt(page)).toBeVisible();
  await keep.click();
  await expect(discardPrompt(page)).toHaveCount(0);
  await expect(cancel).toBeFocused();
  await expectDocked(page, braking);
  await finishEdit(page);
  await expect(tabs).toHaveText([...BUILTIN, "Page 9"]);
  await expectDocked(page, braking);
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.at(-1)?.name).toBe("Page 9");
  expect(((await savedPanelLayout(request, KEY)) as Paged).pages!.at(-1)!.docked).toContain(braking);

  await page.reload();
  await expect(tabs).toHaveText([...BUILTIN, "Page 9"]);
  await expectDocked(page, braking);
});

test("E8-3: page names stay stable and renamed or moved pages keep their order across reloads", async ({ page, request, browser, baseURL }) => {
  const url = await openSpectate(page, request);
  const tabs = pageTabs(page);
  const rename = page.locator("[data-dock-page-name]");

  await runAction(page, /^New page/);
  await cardAdd(page, braking).click();
  await finishEdit(page);
  await runAction(page, /^New page/);
  await cardAdd(page, throttle).click();
  await finishEdit(page);
  await expect(tabs).toHaveText([...BUILTIN, "Page 9", "Page 10"]);

  await pageButton(page, 8).dblclick();
  await expect(rename).toBeFocused();
  await rename.fill("Late braking");
  await rename.press("Enter");
  await expect(rename).toHaveCount(0);
  await expect(pageButton(page, 8)).toHaveText("Late braking");

  await runAction(page, /^Rename page/);
  await expect(rename).toBeFocused();
  await rename.fill("Discarded name");
  await rename.press("Escape");
  await expect(rename).toHaveCount(0);
  await expect(pageButton(page, 8)).toHaveText("Late braking");
  await expect(drawer(page)).toHaveCount(0);

  await pageButton(page, 1).click();
  await runAction(page, /^Delete page/);
  const expectedAfterDelete = ["Overview", "Car now", "Section", "Corner phases", "Balance", "Braking", "Traction", "Late braking", "Page 10"];
  await expect(tabs).toHaveText(expectedAfterDelete);
  await page.reload();
  await expect(tabs).toHaveText(expectedAfterDelete);

  await pageButton(page, 0).click();
  await actionsMenu(page).click();
  await expect(menuItem(page, /^Move page left/)).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  await pageButton(page, 8).click();
  await runAction(page, /^Move page left/);
  const expectedAfterMove = ["Overview", "Car now", "Section", "Corner phases", "Balance", "Braking", "Traction", "Page 10", "Late braking"];
  await expect(tabs).toHaveText(expectedAfterMove);
  await expect(pageButton(page, 7)).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(tabs).toHaveText(expectedAfterMove);

  await dragTab(page, 8, 5);
  const expectedAfterDrag = ["Overview", "Car now", "Section", "Corner phases", "Balance", "Late braking", "Braking", "Traction", "Page 10"];
  await expect(tabs).toHaveText(expectedAfterDrag);
  await expect.poll(async () => ((await savedPanelLayout(request, KEY)) as Paged).pages?.map((entry) => entry.name ?? entry.preset)).toContain("Late braking");

  const fresh = await browser.newContext({ baseURL, viewport: { width: 1600, height: 1000 } });
  try {
    const other = await fresh.newPage();
    await other.goto(url);
    await expect(other.locator("[data-spectate-workspace]")).toBeVisible();
    await expect(pageTabs(other)).toHaveText(expectedAfterDrag);
  } finally {
    await fresh.close();
  }
});

test("E8-4: a deleted page can be undone from a floating notice and restored from the menu", async ({ page, request }) => {
  await openSpectate(page, request);
  const tabs = pageTabs(page);
  const strip = page.locator("[data-dock-pages]");
  await actionsMenu(page).click();
  await expect(menuItem(page, /^Restore built-in pages/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await pageButton(page, 1).click();
  const [stripBefore, actionsBefore] = [await box(strip), await box(actionsMenu(page))];
  await runAction(page, /^Delete page/);
  await expect(undoNotice(page)).toBeVisible();
  await expect(undoNotice(page)).toContainText("Time loss");
  const [stripWhile, actionsWhile, notice] = [await box(strip), await box(actionsMenu(page)), await box(undoNotice(page))];
  expect([stripWhile.y, stripWhile.height]).toEqual([stripBefore.y, stripBefore.height]);
  expect([actionsWhile.y, actionsWhile.height]).toEqual([actionsBefore.y, actionsBefore.height]);
  expect(notice.y).toBeGreaterThan(stripWhile.y + stripWhile.height);
  await expect(tabs).toHaveText(BUILTIN.filter((name) => name !== "Time loss"));

  await page.locator("[data-dock-page-undo-action]").click();
  await expect(undoNotice(page)).toHaveCount(0);
  await expect(tabs).toHaveText(BUILTIN);

  await pageButton(page, 1).click();
  await runAction(page, /^Delete page/);
  await pageButton(page, 2).click();
  await expect(pageButton(page, 2)).toHaveText("Section");
  await runAction(page, /^Delete page/);
  await expect(tabs).toHaveText(["Overview", "Car now", "Corner phases", "Balance", "Braking", "Traction"]);
  const active = (await activeTab(page).innerText()).trim();
  await runAction(page, /^Restore built-in pages/);
  await expect(tabs).toHaveText(BUILTIN);
  await expect(activeTab(page)).toHaveText(active);
  await page.reload();
  await expect(tabs).toHaveText(BUILTIN);
});

test("E8-5: at 20 pages creating is disabled with the limit reason and More pages reaches clipped tabs", async ({ page, request }) => {
  const extra = Array.from({ length: 19 }, (_, index) => index === 0
    ? { preset: "basics", widths: {}, railWidth: null, docked: [] as string[] }
    : { widths: {}, railWidth: null, docked: [braking], name: `Custom ${index + 1}` });
  const seeded = await request.put(`/api/settings/panel-layouts/${KEY}`, {
    data: { widths: {}, railWidth: null, docked: [telemetry], order: [telemetry], knownPresets: KNOWN_PRESETS, pages: extra, activePage: 0 },
  });
  expect(seeded.ok()).toBe(true);
  await openSpectate(page, request);
  await page.setViewportSize({ width: 900, height: 1000 });
  const tabs = pageTabs(page);
  await expect(tabs).toHaveCount(20);

  await actionsMenu(page).click();
  for (const name of [/^New page/, /^Duplicate page/]) {
    await expect(menuItem(page, name)).toHaveAttribute("aria-disabled", "true");
    await expect(menuItem(page, name)).toContainText(LIMIT_REASON);
  }
  await page.keyboard.press("Escape");
  await pageButton(page, 1).click();
  await actionsMenu(page).click();
  await expect(menuItem(page, /^Edit dock/)).toHaveAttribute("aria-disabled", "true");
  await expect(menuItem(page, /^Edit dock/)).toContainText(LIMIT_REASON);
  await page.keyboard.press("Escape");
  await pageButton(page, 0).click();

  const more = page.locator("[data-dock-pages-more]");
  await expect(more).toBeVisible();
  await expect(more).toHaveText(/^\d+$/);
  const clipped = Number((await more.innerText()).trim());
  expect(clipped).toBeGreaterThan(0);
  await more.click();
  const entries = page.getByRole("menuitem");
  await expect(entries).toHaveCount(clipped);
  await expect(entries.last()).toHaveText("Custom 19");
  await entries.last().click();
  await expect(pageButton(page, 19)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => {
    const [strip, tab] = [await box(page.locator("[data-dock-pages]")), await box(pageButton(page, 19))];
    return tab.x >= strip.x - 1 && tab.x + tab.width <= strip.x + strip.width + 1;
  }).toBe(true);
});

test("E8-6: an empty page offers Add widgets on desktop and the widen-the-window reason on a narrow window", async ({ page, request }) => {
  await openSpectate(page, request);
  const tabs = pageTabs(page);
  const empty = page.locator("[data-dock-empty]");

  await runAction(page, /^New page/);
  await finishEdit(page);
  await expect(tabs).toHaveText([...BUILTIN, "Page 9"]);
  await expect(empty).toBeVisible();
  await page.locator("[data-dock-empty-action]").click();
  await expect(drawer(page)).toBeVisible();
  await page.locator("[data-dock-cancel]").click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(discardPrompt(page)).toHaveCount(0);
  await expect(tabs).toHaveText([...BUILTIN, "Page 9"]);
  await expect(empty).toBeVisible();

  await page.setViewportSize({ width: 700, height: 1000 });
  await expect(empty).toContainText(NARROW_REASON);
  await expect(page.locator("[data-dock-empty-action]")).toHaveCount(0);
  await actionsMenu(page).click();
  for (const name of [/^Edit dock/, /^New page/, /^Duplicate page/]) {
    await expect(menuItem(page, name)).toHaveAttribute("aria-disabled", "true");
    await expect(menuItem(page, name)).toContainText(NARROW_REASON);
  }
  for (const name of [/^Rename page/, /^Move page left/, /^Delete page/]) await expect(menuItem(page, name)).not.toHaveAttribute("aria-disabled", "true");
  await menuItem(page, /^Rename page/).click();
  const rename = page.locator("[data-dock-page-name]");
  await expect(rename).toBeFocused();
  await rename.fill("Quiet");
  await rename.press("Enter");
  await expect(tabs).toHaveText([...BUILTIN, "Quiet"]);

  await runAction(page, /^Move page left/);
  await expect(tabs).toHaveText([...BUILTIN.slice(0, 7), "Quiet", "Traction"]);

  await pageButton(page, 1).click();
  await runAction(page, /^Delete page/);
  await expect(tabs).toHaveCount(8);
  await runAction(page, /^Restore built-in pages/);
  await expect(tabs).toHaveText([...BUILTIN.slice(0, 7), "Quiet", "Traction"]);
  await expect(drawer(page)).toHaveCount(0);
});

test("E8-7: the drawer keeps the scene visible at a fixed width, announces and focuses on Add, and filters counts", async ({ page, request }) => {
  await openSpectate(page, request);
  const workspace = page.locator("[data-spectate-workspace]");
  await expect(workspace.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true");

  await runAction(page, /^New page/);
  await expect(drawer(page)).toBeVisible();
  await expect(catalog(page)).toBeVisible();
  const search = page.locator("[data-dock-search]");
  await expect(search).toBeFocused();
  const emptyWidth = (await box(drawer(page))).width;
  expect(emptyWidth).toBeCloseTo(352, 0);
  const [scene, panel] = [await box(workspace.locator("[data-spectate-scene]")), await box(drawer(page))];
  expect(scene.width).toBeGreaterThan(300);
  expect(panel.x).toBeGreaterThan(scene.x + 300);
  await expect(workspace.locator("[data-spectate-scene]")).toBeVisible();

  const adds = page.locator("[data-dock-add]");
  const ids = await adds.evaluateAll((items) => items.slice(0, 2).map((item) => item.getAttribute("data-dock-add")!));
  const label = (await adds.first().getAttribute("aria-label"))!.replace(/^Add /, "");
  await adds.first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-dock-status]")).toHaveText(`Added ${label}`);
  await expect(cardAdd(page, ids[1]!)).toBeFocused();
  for (let index = 0; index < 4; index++) await adds.first().click();
  await expect(page.locator("[data-dock-remove]")).toHaveCount(5);
  expect((await box(drawer(page))).width).toBeCloseTo(emptyWidth, 0);

  await expect(catalog(page).locator('[data-dock-category-section="pages"], [data-dock-category="pages"]')).toHaveCount(0);
  await expect(catalog(page).locator('[data-dock-category="live"]')).toContainText("Live");
  const cards = catalog(page).locator("[data-dock-card]");
  const chipMismatches = () => catalog(page).locator("[data-dock-category]").evaluateAll((chips) => chips.flatMap((chip) => {
    const category = chip.getAttribute("data-dock-category")!;
    if (category === "all") return [];
    const shown = chip.closest("[data-dock-catalog]")!.querySelectorAll(`[data-dock-card-category="${category}"]`).length;
    return Number(chip.textContent!.trim().match(/\d+$/)![0]) === shown ? [] : [category];
  }));
  await expect.poll(chipMismatches).toEqual([]);
  const total = await cards.count();
  const lastLabel = (await cards.last().locator("[data-dock-add]").getAttribute("aria-label"))!.replace(/^Add /, "");
  await search.fill(lastLabel);
  await expect.poll(() => cards.count()).toBeLessThan(total);
  await expect.poll(() => cards.count()).toBeGreaterThan(0);
  await expect.poll(chipMismatches).toEqual([]);
  await search.fill("zzzz");
  await expect(cards).toHaveCount(0);
  await expect.poll(chipMismatches).toEqual([]);
  await search.fill("");

  await cards.last().scrollIntoViewIfNeeded();
  await expect(page.locator("[data-dock-done]")).toBeInViewport();
  await expect(page.locator("[data-dock-cancel]")).toBeInViewport();
});

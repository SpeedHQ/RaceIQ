import { expect, test, type Locator, type Page } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { resetPanelLayouts, savedPanelLayout } from "../../support/panel-layouts";
import { actionsMenu, dockAction, toggleEdit } from "../../support/dock-actions";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

const KEY = "spectate-panel-width";
const braking = "spectate-analytics-braking", throttle = "spectate-analytics-throttle", grip = "spectate-analytics-grip";
const telemetry = "spectate-telemetry-panel", insights = "spectate-insights-panel", ai = "spectate-ai-panel";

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
const cardAdd = (page: Page, id: string) => card(page, id).locator(":scope > div:first-child").getByRole("button", { name: /^Add /, exact: false });
const catalog = (page: Page) => page.locator("[data-dock-catalog]");
const columns = (page: Page) => page.locator("[data-spectate-workspace] [data-panel-column]").evaluateAll((items) =>
  items.map((column) => [...column.querySelectorAll(":scope > [data-panel-drop] > section")].map((section) => section.id)));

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

  // 3: Classic is read-only; its Actions menu offers Duplicate but not Edit, and the copy is editable.
  await actionsMenu(page).click();
  await expect(page.getByRole("menuitem", { name: "Edit dock", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Duplicate page", exact: true }).click();
  await expect(pageButton(page, 1)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => ((await savedPanelLayout(request, KEY)) as Paged).activePage).toBe(1);
  const duplicated = await savedPanelLayout(request, KEY);
  await toggleEdit(page);
  await expect(catalog(page)).toBeVisible();
  await expect(card(page, braking)).toBeVisible();
  await expect(card(page, telemetry)).toHaveCount(0);

  // 4
  const preview = card(page, braking).locator("[data-dock-preview]");
  // Previews render only while on screen, and section stats sit below the current-packet and segment groups.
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
  const throttleBox = (await card(page, throttle).boundingBox())!;
  const target = (await page.locator(`section#${telemetry}`).boundingBox())!;
  await page.mouse.move(throttleBox.x + throttleBox.width / 2, throttleBox.y + throttleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height * 0.8, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await columns(page)).find((column) => column.includes(telemetry))).toEqual([telemetry, throttle]);

  // 7
  await page.locator(`[data-dock-remove="${insights}"]`).click();
  await expect(section(page, insights)).toHaveCount(0);
  await expect(card(page, insights)).toBeVisible();

  // 8
  expect(await savedPanelLayout(request, KEY)).toEqual(duplicated);

  // 9
  await toggleEdit(page);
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

  // 11
  const committed = await savedPanelLayout(request, KEY);
  settingsWrites.length = 0;
  await toggleEdit(page);
  await cardAdd(page, grip).click();
  await expectDocked(page, grip);
  await page.keyboard.press("Escape");
  await expect(catalog(page)).toHaveCount(0);
  await expect(section(page, grip)).toHaveCount(0);
  expect(await savedPanelLayout(request, KEY)).toEqual(committed);
  expect(settingsWrites).toEqual([]);

  // 12
  await toggleEdit(page);
  await expect(card(page, ai)).toHaveCount(0);
  await expect(page.locator(`[data-dock-remove="${ai}"]`)).toHaveCount(0);
  await expect(aiToggle(page)).toHaveCount(0);
  expect(aiRequests).toEqual([]);
});

const pageButton = (page: Page, index: number) => page.locator(`[data-dock-pages] [data-dock-page="${index}"]`);
type Paged = { pages?: { docked?: string[] }[]; activePage?: number };

test("Dock pages: add, persist, switch, delete and discard", async ({ page, request, browser, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  const url = `/fm23/compare?${compareQuery(pair)}&view=spectate`;

  await page.goto(url);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(page.locator("[data-dock-pages] [data-dock-page]")).toHaveText(["Classic", "Time loss", "Car now", "Section", "Corner phases", "Balance", "Braking", "Traction"]);
  await expect(pageButton(page, 0)).toHaveAttribute("aria-pressed", "true");

  // 1
  await dockAction(page, "New page");
  await expect(page.locator("[data-dock-page-name]")).toHaveAttribute("placeholder", "Page 9");
  await expect(catalog(page)).toBeVisible();
  await cardAdd(page, braking).click();
  await expectDocked(page, braking);
  await toggleEdit(page);
  await expect(catalog(page)).toHaveCount(0);

  // 2
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.length).toBe(8);
  const saved = await savedPanelLayout(request, KEY) as Paged;
  expect(saved.pages!.at(-1)!.docked).toContain(braking);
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
    await expect(other.locator("[data-dock-pages] [data-dock-page]")).toHaveCount(9);
    await expect(pageButton(other, 8)).toHaveAttribute("aria-pressed", "true");
    await expectDocked(other, braking);
  } finally {
    await fresh.close();
  }

  // 5: the catalog never offers AI; Delete in the Actions menu removes the open page and saves.
  await toggleEdit(page);
  await expect(card(page, ai)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(catalog(page)).toHaveCount(0);
  await dockAction(page, "Delete page");
  await expect(pageButton(page, 8)).toHaveCount(0);
  await expect.poll(async () => (await savedPanelLayout(request, KEY) as Paged).pages?.length).toBe(7);

  // 6
  for (let index = 0; index < 6; index++) {
    await pageButton(page, index).click();
    await expect(aiToggle(page)).toBeVisible();
    await expect(page.locator(`[data-dock-remove="${ai}"]`)).toHaveCount(0);
  }
});

test("Built-in pages offer only Duplicate; copies are renamed, edited alone, and built-ins deleted and added back", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  const tabs = page.locator("[data-dock-pages] [data-dock-page]");
  type Saved = { pages?: { preset?: string; docked?: string[]; name?: string }[] };
  const presetsSaved = async () => ((await savedPanelLayout(request, KEY)) as Saved).pages?.map((entry) => entry.preset);

  await pageButton(page, 4).click();
  await actionsMenu(page).click();
  await expect(page.getByRole("menuitem", { name: "Duplicate page", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Edit dock", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-dock-edit], [data-dock-remove]")).toHaveCount(0);
  const cornersPanels = await page.locator("[data-spectate-workspace] [data-panel-header]").evaluateAll((items) => items.map((item) => item.getAttribute("data-panel-header")));
  expect(cornersPanels.length).toBeGreaterThan(1);

  await dockAction(page, "Duplicate page");
  await expect(tabs).toHaveText(["Classic", "Time loss", "Car now", "Section", "Corner phases", "Page 6", "Balance", "Braking", "Traction"]);
  await expect(pageButton(page, 5)).toHaveAttribute("aria-pressed", "true");
  await toggleEdit(page);
  // Edit mode works on the open page only: the other pages and the AI analysis button step aside.
  await expect(tabs).toHaveCount(0);
  await expect(aiToggle(page)).toHaveCount(0);
  await page.keyboard.press("Alt+1");
  await expect(catalog(page)).toBeVisible();
  await page.locator("[data-dock-page-name]").fill("My corners");
  await page.locator(`[data-dock-remove="${cornersPanels[0]}"]`).click();
  await expect(section(page, cornersPanels[0]!)).toHaveCount(0);
  await toggleEdit(page);
  await expect(tabs).toHaveText(["Classic", "Time loss", "Car now", "Section", "Corner phases", "My corners", "Balance", "Braking", "Traction"]);
  await expect(pageButton(page, 5)).toHaveAttribute("aria-pressed", "true");
  await expect(aiToggle(page)).toBeVisible();
  await expect.poll(async () => ((await savedPanelLayout(request, KEY)) as Saved).pages?.[4]?.name).toBe("My corners");
  const copy = ((await savedPanelLayout(request, KEY)) as Saved).pages![4]!;
  expect(copy.preset).toBeUndefined();
  expect(copy.docked).toEqual(expect.arrayContaining(cornersPanels.slice(1)));
  expect(copy.docked).not.toContain(cornersPanels[0]);
  await pageButton(page, 4).click();
  await expect(section(page, cornersPanels[0]!)).toBeVisible();

  await dockAction(page, "Delete page");
  await expect(tabs).toHaveText(["Classic", "Time loss", "Car now", "Section", "My corners", "Balance", "Braking", "Traction"]);
  await expect.poll(async () => (await presetsSaved())?.includes("corners")).toBe(false);

  await page.reload();
  await expect(tabs).toHaveText(["Classic", "Time loss", "Car now", "Section", "My corners", "Balance", "Braking", "Traction"]);
  await pageButton(page, 4).click();
  await toggleEdit(page);
  // Pages offers a blank page plus the premade pages that were deleted; a premade one comes back as itself, read-only.
  await page.locator('[data-dock-category="pages"]').click();
  await expect(card(page, "page:car")).toHaveCount(0);
  await cardAdd(page, "page:blank").click();
  await expect(page.locator("[data-dock-page-name]")).toHaveAttribute("placeholder", "Page 9");
  await expect(page.locator("[data-spectate-workspace] [data-panel-header]")).toHaveCount(0);
  await cardAdd(page, "page:corners").click();
  await expect(catalog(page)).toHaveCount(0);
  await expect(page.locator("[data-dock-page-name]")).toHaveCount(0);
  await expect(tabs).toHaveText(["Classic", "Time loss", "Car now", "Section", "Corner phases", "My corners", "Balance", "Braking", "Traction", "Page 10"]);
  await expect(pageButton(page, 4)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(presetsSaved).toEqual(["basics", "current", "segment", "corners", undefined, "car", "braking", "traction", undefined]);
  // A full dock disables New page and says why on hover.
  await actionsMenu(page).click();
  const newPage = page.getByRole("menuitem", { name: "New page", exact: true });
  await expect(newPage).toHaveAttribute("aria-disabled", "true");
  await expect(newPage).toHaveAttribute("title", "The dock holds up to 10 pages. Delete a page to add another.");
  await page.keyboard.press("Escape");
});

test("Pages API caps at 9 and keeps legacy layouts unchanged", async ({ request }) => {
  const put = (key: string, data: unknown) => request.put(`/api/settings/panel-layouts/${key}`, { data });
  const eleven = Array.from({ length: 11 }, (_, index) => ({ widths: {}, railWidth: null, docked: [`p${index}`] }));
  expect((await put(KEY, { widths: {}, railWidth: null, pages: eleven, activePage: 2 })).ok()).toBe(true);
  const saved = await savedPanelLayout(request, KEY) as Paged;
  expect(saved.pages).toHaveLength(9);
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
  await dockAction(page, "Duplicate page");
  await toggleEdit(page);
  await cardAdd(page, grip).click();
  await toggleEdit(page);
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

test("Segment plots hold still inside a segment while current-packet widgets follow the cursor", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await pageButton(page, 3).click();
  await expectDocked(page, ggPlot);
  await dockAction(page, "Duplicate page");
  await expect(pageButton(page, 4)).toHaveAttribute("aria-pressed", "true");
  await toggleEdit(page);
  await cardAdd(page, liveInputs).click();
  await toggleEdit(page);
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
  await dockAction(page, "Duplicate page");
  await toggleEdit(page);
  await expect(catalog(page)).toBeVisible();
  // Motion-only telemetry loads first; plots join the catalog once the full recording arrives.
  await expect(catalog(page).locator("[data-dock-category=\"plots\"]")).toBeVisible();
  const sections = catalog(page).locator("[data-dock-category-section]");
  const order = await sections.evaluateAll((items) => items.map((item) => item.getAttribute("data-dock-category-section")));
  expect(order).toEqual(["pages", "basics", "live", "plots", "traces", "stats", "panels"].filter((category) => order.includes(category)));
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
});

test("Edit dock button is absent on narrow viewports", async ({ page, request }) => {
  await page.setViewportSize({ width: 700, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(page.locator("[data-dock-edit]")).toHaveCount(0);
});

const ers = "spectate-analytics-ers";

test("E6a: Forza strip has Classic and the six shared pages, and no ERS widget", async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await expect(page.locator("[data-dock-pages] [data-dock-page]")).toHaveText(["Classic", "Time loss", "Car now", "Section", "Corner phases", "Balance", "Braking", "Traction"]);
  await dockAction(page, "Duplicate page");
  await toggleEdit(page);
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
  await expect(page.locator("[data-dock-pages] [data-dock-page]")).toHaveText(["Classic", "Time loss", "Car now", "Section", "Corner phases", "Balance", "Braking", "Traction", "Energy"]);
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
  await expect(page.locator("[data-dock-pages] [data-dock-page]")).toHaveCount(1);

  await dockAction(page, "Duplicate page");
  await toggleEdit(page);
  await cardAdd(page, grip).click();
  await toggleEdit(page);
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

import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { compareQuery, getDistinctPair, selectRacingLineMode } from "@raceiq/e2e-support/compare/interaction-helpers"
import { getSeededLaps } from "@raceiq/e2e-support/compare/helpers";
import { resetPanelLayouts } from "../../support/panel-layouts";
import { cleanDisposable, importDisposableLap } from "@raceiq/e2e-support/support/session-fixtures";

const fakeF1SceneBase = "/api/replay/f1-scene/resources/00000000-0000-4000-8000-000000000000";
const heldF1SceneMesh = `${fakeF1SceneBase}/mesh/0`;

const TELEMETRY = "spectate-telemetry-panel", CAR = "spectate-2d-panel", DATA = "spectate-data-panel", INSIGHTS = "spectate-insights-panel", AI = "spectate-ai-panel";
const LAYOUT_URL = "/api/settings/panel-layouts/spectate-panel-width";
const KNOWN_PRESETS = ["classic", "basics", "current", "segment", "corners", "car", "braking", "traction", "hybrid"];

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

const pageTab = (page: Page, index: number) => page.locator(`[data-dock-page="${index}"]`);

async function seedPages(request: APIRequestContext, pages: string[][]) {
  const layout = (docked: string[]) => ({ widths: {}, railWidth: null, docked, order: docked });
  const [first, ...rest] = pages;
  const response = await request.put(LAYOUT_URL, { data: { ...layout(first!), pages: rest.map(layout), knownPresets: KNOWN_PRESETS, activePage: 0 } });
  expect(response.ok()).toBe(true);
}

function scenePacket(header: object, ...arrays: (Float32Array | Uint32Array)[]) {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const offset = 4 + Math.ceil(json.length / 4) * 4;
  const data = new Uint8Array(offset + arrays.reduce((size, array) => size + array.byteLength, 0));
  new DataView(data.buffer).setUint32(0, json.length, true);
  data.set(json, 4);
  let cursor = offset;
  for (const array of arrays) {
    data.set(new Uint8Array(array.buffer), cursor);
    cursor += array.byteLength;
  }
  return Buffer.from(data.buffer);
}

/** Serves a two-mesh F1 venue in place of the installed game; mesh 0 waits for `release`. */
async function fakeF1Scenery(page: Page, release: Promise<void>) {
  const triangle = scenePacket(
    { positions: [0, 9], indices: [36, 3], groups: [{ material: 0, start: 0, count: 3 }] },
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), new Uint32Array([0, 1, 2]),
  );
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const base = Buffer.alloc(144);
  for (const mesh of [0, 1]) {
    base.writeUInt32LE(mesh, mesh * 72);
    base.writeUInt32LE(1, mesh * 72 + 4);
    identity.forEach((value, i) => base.writeFloatLE(value, mesh * 72 + 8 + i * 4));
  }
  await page.route("**/api/replay/f1-scene/venue?*", route => route.fulfill({
    json: { cellSize: 100, cells: ["base"], roadBounds: [-1, -1, -1, 1, 1, 1], placements: 2, meshCount: 2, resourceBase: fakeF1SceneBase },
  }));
  await page.route(`**${fakeF1SceneBase}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${fakeF1SceneBase}/cell/base`) return route.fulfill({ contentType: "application/octet-stream", body: base });
    if (path === `${fakeF1SceneBase}/material/0`) return route.fulfill({ contentType: "application/octet-stream", body: scenePacket({ doubleSide: true }) });
    if (path === heldF1SceneMesh) await release;
    if (/\/mesh\/[01]$/.test(path)) return route.fulfill({ contentType: "application/octet-stream", body: triangle });
    return route.fulfill({ status: 404, json: { error: "F1 scene generation not found" } });
  });
}

const MASKS = [0, 1, 3, 15, 13, 12, 14, 2];

test("Spectate panel headers stay aligned and remember opened panels", async ({ page, request }) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, "acc");
  const dockable = [TELEMETRY, CAR, DATA, INSIGHTS];
  const docked = (mask: number) => dockable.filter((_, index) => mask & (1 << index));
  await seedPages(request, MASKS.map(docked));
  await page.setViewportSize({ width: 2600, height: 1000 });
  await page.goto(`/acc/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`);
  const aiToggle = page.locator(`[data-panel-toggle="${AI}"]`);
  const expectShown = async (mask: number) => {
    for (const [index, id] of dockable.entries()) await expect(page.locator(`#${id}`)).toHaveCount(mask & (1 << index) ? 1 : 0);
  };
  await expect(page.locator("[data-dock-pages]")).toBeVisible();
  for (const [index, mask] of MASKS.entries()) {
    await pageTab(page, index).click();
    await expect(pageTab(page, index)).toHaveAttribute("aria-pressed", "true");
    await expectShown(mask);
    const layout = await page.evaluate((panelIds) => ({
      headers: Array.from(document.querySelectorAll("[data-panel-header]"), (element) => {
        const box = element.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, height: box.height };
      }),
      panels: panelIds.filter((id) => document.getElementById(id)).map((id) => {
        const header = document.querySelector(`[data-panel-header="${id}"]`)!.getBoundingClientRect();
        const panel = document.getElementById(id)!.getBoundingClientRect();
        return { id, offset: Math.abs(header.left - panel.left), widthDifference: Math.abs(header.width - panel.width) };
      }),
    }), dockable);
    expect(layout.headers).toHaveLength(docked(mask).length);
    for (const header of layout.headers) {
      expect(header.height).toBe(layout.headers[0]!.height);
      expect(header.top).toBe(layout.headers[0]!.top);
      expect(header.bottom).toBe(layout.headers[0]!.bottom);
    }
    for (const panel of layout.panels) {
      expect(panel.offset, `${panel.id} header follows panel opening immediately`).toBeLessThanOrEqual(1);
      expect(panel.widthDifference, `${panel.id} header matches panel width`).toBeLessThanOrEqual(1);
    }
  }
  if ((await aiToggle.getAttribute("aria-pressed")) !== "true") await aiToggle.click();
  const aiHeader = page.locator(`[data-panel-titlebar="${AI}"]`);
  await expect(aiHeader.getByRole("button", { name: "Clear chat", exact: true })).toBeVisible();
  await aiHeader.getByRole("button", { name: "Collapse AI Analysis", exact: true }).click();
  await expect(aiHeader.getByRole("button", { name: "Expand AI Analysis", exact: true })).toHaveAttribute("aria-expanded", "false");
  await aiHeader.getByRole("button", { name: "Expand AI Analysis", exact: true }).click();
  await page.reload();
  await expect(pageTab(page, MASKS.length - 1)).toHaveAttribute("aria-pressed", "true");
  await expectShown(MASKS.at(-1)!);
  await expect(aiToggle).toHaveAttribute("aria-pressed", "true");
  const carPanel = page.getByTestId("spectate-car-panel");
  await expect(carPanel.getByRole("img")).toHaveCount(8);
  expect(await carPanel.evaluate((element) => element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth), "both cars fit without adding panel scrolling").toBe(true);
  await expect(carPanel.getByText("Distribution", { exact: true })).toHaveCount(0);
  await carPanel.locator('[data-slot="tooltip-trigger"]').first().hover();
  await expect(page.getByRole("tooltip")).toContainText("Share of current shock compression; this is not measured tire load.");
  await page.mouse.move(0, 0);
  const allPanels = MASKS.indexOf(15);
  await page.setViewportSize({ width: 700, height: 950 });
  await pageTab(page, allPanels).click();
  await expectShown(15);
  await page.reload();
  // Narrow workspaces stack every docked panel; the selected page survives reload.
  await expect(pageTab(page, allPanels)).toHaveAttribute("aria-pressed", "true");
  await expectShown(15);
  await page.setViewportSize({ width: 900, height: 950 });
  await expect(page.locator("[data-mobile-panel-tabs]")).toHaveCount(0);
  if ((await aiToggle.getAttribute("aria-pressed")) === "true") await aiToggle.click();
  await expect(aiToggle).toHaveAttribute("aria-pressed", "false");
  const compactLayout = await page.locator("[data-spectate-view]").evaluate((root) => {
    const rail = root.querySelector<HTMLElement>("aside")!;
    const scene = root.querySelector<HTMLElement>("main")!;
    const playback = root.querySelector<HTMLElement>("[data-spectate-playback]")!;
    return {
      workspace: root.getBoundingClientRect().width,
      rail: rail.getBoundingClientRect().width,
      railContent: rail.scrollWidth,
      scene: scene.getBoundingClientRect().width,
      playback: playback.getBoundingClientRect().width,
    };
  });
  const minSceneWidth = Math.min(320, compactLayout.workspace * 0.5);
  expect(compactLayout.scene, "open panels must leave scene space").toBeGreaterThanOrEqual(minSceneWidth);
  expect(compactLayout.playback, "playback controls remain visible").toBeGreaterThan(0);
  expect(compactLayout.rail, "panel rail must stay within scene-preserving width").toBeLessThanOrEqual(compactLayout.workspace - minSceneWidth + 1);
  expect(compactLayout.railContent, "overflowing panels remain horizontally scrollable").toBeGreaterThan(compactLayout.rail);
});

test("Spectate Data switches one recorded lap at a time and follows seeks", async ({ page, request }, testInfo) => {
  const pair = await getDistinctPair(request, "acc");
  await seedPages(request, [[DATA], []]);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/acc/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`);
  const panel = page.locator("#spectate-data-panel");
  await expect(panel).toBeVisible();
  const seek = page.getByRole("slider", { name: "Replay position" });
  await seek.press("Home");
  const packets: number[] = [];
  for (const [side, lap] of [["A", pair.lapA], ["B", pair.lapB]] as const) {
    await panel.getByRole("tab", { name: side, exact: true }).click();
    await expect(panel.getByRole("tab", { name: side, exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(panel.getByRole("tabpanel")).toHaveCount(1);
    await panel.getByRole("button", { name: "Copy telemetry JSON", exact: true }).click();
    const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    const response = await request.get(`/api/laps/${lap.id}/semantic-telemetry`, { headers: { "X-Game-Id": "acc" } });
    expect(response.ok()).toBe(true);
    const replay = await response.json();
    const frame = replay.envelopes.find((entry: { sequence: number }) => entry.sequence === copied.packetNumber);
    expect(frame).toBeDefined();
    expect(copied.values["motion.speed"]).toBe(frame.values.find((entry: { semanticId: string }) => entry.semanticId === "motion.speed").value);
    packets.push(copied.packetNumber);
  }
  await seek.press("PageUp");
  await panel.getByRole("button", { name: "Copy telemetry JSON", exact: true }).click();
  const afterSeek = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(afterSeek.packetNumber).toBeGreaterThan(packets[1]!);
  await page.screenshot({ path: testInfo.outputPath("spectate-data-b.png"), animations: "disabled" });
  await pageTab(page, 1).click();
  await expect(panel).toHaveCount(0);
  await pageTab(page, 0).click();
  await expect(panel.getByRole("tab", { name: "A", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(panel.getByRole("tab", { name: "B", exact: true })).toBeVisible();
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});


type ReplayEntry = { semanticId: string; value: unknown; state?: string; freshness?: string };
type Replay = { envelopes: Array<{ observedAt: { domain: string; milliseconds: number }; values: ReplayEntry[] }> };
const valid = (entry: ReplayEntry | undefined) => entry && (!entry.state || entry.state === "ok") && (!entry.freshness || entry.freshness === "fresh");

function recordedModeAt(replay: Replay, target: number): string {
  const firstObserved = replay.envelopes[0]!.observedAt;
  const nativeStart = replay.envelopes.find((frame) => {
    const entry = frame.values.find((value) => value.semanticId === "timing.current-lap");
    return valid(entry) && typeof entry!.value === "number" && entry!.value >= 0;
  });
  if (!nativeStart) throw new Error("F1 acceptance requires a recorded native lap clock");
  const firstClock = nativeStart.values.find((value) => value.semanticId === "timing.current-lap")!.value as number;
  const origin = firstClock - Math.max(0, (nativeStart.observedAt.milliseconds - firstObserved.milliseconds) / 1000);
  let previous = -Infinity, mode = "unavailable";
  for (const frame of replay.envelopes) {
    const clock = frame.values.find((value) => value.semanticId === "timing.current-lap");
    const time = valid(clock) && typeof clock!.value === "number" && clock!.value >= 0
      ? clock!.value - origin : (frame.observedAt.milliseconds - firstObserved.milliseconds) / 1000;
    if (time < 0) continue;
    if (time < previous - 0.001 || time > target + 1e-7) break;
    const entry = frame.values.find((value) => value.semanticId === "fuel.ers-deploy-mode");
    mode = valid(entry) && /^[0-3]$/.test(String(entry!.value)) ? String(entry!.value) : "unavailable";
    previous = time;
  }
  return mode;
}

test("Spectate remembers vertical toolbar toggles across view changes and reloads", async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, "acc");
  const url = `/acc/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`;
  await page.goto(url);
  const direction = page.getByRole("switch", { name: "Follow car A direction", exact: true });
  const trails = page.locator("[data-tire-trail-mode]");
  const line = page.locator("[data-racing-line-mode]");
  const position = page.getByRole("switch", { name: "Lock cars to same track position", exact: true });
  const overviewToggle = page.getByRole("switch", { name: "Circuit overview", exact: true });
  const overview = page.getByRole("region", { name: "Circuit overview", exact: true });
  await expect(overviewToggle).toBeChecked();
  await expect(overview).toBeVisible();
  await overviewToggle.click();
  await expect(overview).toHaveCount(0);
  await expect(direction).not.toBeChecked();
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "off");
  await expect(line).toHaveAttribute("data-racing-line-mode", "off");
  await expect(position).toBeChecked();
  await direction.click();
  await trails.click();
  await expect(line).toBeEnabled();
  await selectRacingLineMode(line, "track");
  await position.click();
  const expectSaved = async () => {
    await expect(overviewToggle).not.toBeChecked();
    await expect(overview).toHaveCount(0);
    await expect(direction).toBeChecked();
    await expect(trails).toHaveAttribute("data-tire-trail-mode", "short");
    await expect(line).toHaveAttribute("data-racing-line-mode", "track");
    await expect(position).not.toBeChecked();
    await expect(page.locator("[data-spectate-playback]")).toHaveAttribute("data-position-lock", "false");
  };
  await page.getByRole("tab", { name: "Focus View", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Focus View", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Spectate", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Spectate", exact: true })).toHaveAttribute("aria-selected", "true");
  await expectSaved();
  await page.reload();
  await expectSaved();
  await page.screenshot({ path: testInfo.outputPath("spectate-saved-toolbar.png"), animations: "disabled" });
  const noLinePair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(noLinePair)}&view=spectate&forceWebGL=true`);
  await expect(line).toBeEnabled();
  await expect(line).toHaveAttribute("data-racing-line-mode", "track");
  await expect(line.locator("svg")).toHaveCSS("opacity", "0.4");
  await selectRacingLineMode(line, "off");
  await page.reload();
  await expect(line).toHaveAttribute("data-racing-line-mode", "off");
  await selectRacingLineMode(line, "track");
  await expect(line.locator("svg")).toHaveCSS("opacity", "0.4");
  await page.screenshot({ path: testInfo.outputPath("spectate-unavailable-racing-line.png"), animations: "disabled" });
  await page.goto(url);
  await expectSaved();
  await direction.click();
  await trails.click();
  await trails.click();
  await selectRacingLineMode(line, "off");
  await position.click();
  await overviewToggle.focus();
  await page.keyboard.press("Enter");
  await expect(overview).toBeVisible();
  await expect(direction).not.toBeChecked();
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "off");
  await expect(line).toHaveAttribute("data-racing-line-mode", "off");
  await expect(position).toBeChecked();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("spectate-racing-line-mode"))).toBe("off");
  await page.reload();
  await expect(direction).not.toBeChecked();
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "off");
  await expect(line).toHaveAttribute("data-racing-line-mode", "off");
  await expect(position).toBeChecked();
  await expect(overviewToggle).toBeChecked();
  await expect(overview).toBeVisible();
  await page.evaluate(() => {
    for (const key of ["spectate-direction-lock", "spectate-tire-trail-mode", "spectate-racing-line-mode", "spectate-position-lock", "spectate-track-overview"]) {
      localStorage.setItem(key, "invalid");
    }
  });
  await page.reload();
  await expect(direction).not.toBeChecked();
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "off");
  await expect(line).toHaveAttribute("data-racing-line-mode", "off");
  await expect(position).toBeChecked();
  await expect(overviewToggle).toBeChecked();
  await expect(overview).toBeVisible();
});

test("Compare toolbar controls telemetry and AI across both views", async ({ page, request }, testInfo) => {
  const sourcePair = await getDistinctPair(request, "fm-2023");
  const disposable = await importDisposableLap(request, "fm-2023", "compare-toolbar", sourcePair.lapA.id);
  try {
  const lapA = (await getSeededLaps(request, "fm-2023")).find((lap) => disposable.lapIds.includes(lap.id));
  expect(lapA, "isolated comparison toolbar lap").toBeDefined();
  if (!lapA) throw new Error("Disposable comparison lap is missing");
  const pair = { lapA, lapB: sourcePair.lapB };
  await seedPages(request, [[TELEMETRY], [DATA]]);
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  const view = page.locator("[data-spectate-view]");
  const strip = page.locator("[data-dock-pages]");
  const ai = page.getByRole("button", { name: "AI Analysis", exact: true });
  await expect(view).toBeVisible();
  await expect(ai).toHaveCount(1);
  const scene = view.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true");
  const originalCanvas = await scene.locator("canvas").elementHandle();
  if (!originalCanvas) throw new Error("Spectate canvas is missing");
  // The worker owns the drawing buffer; the DOM canvas only mirrors its committed size.
  // A buffer resize published without a render in the same update would show a cleared scene.
  await originalCanvas.evaluate((canvas) => {
    canvas.dataset.unpaintedResizes = "0";
    canvas.dataset.bufferResizes = "0";
    const observer = new MutationObserver((records) => {
      if (!records.some((record) => record.attributeName === "data-drawing-buffer-size")) return;
      canvas.dataset.bufferResizes = String(Number(canvas.dataset.bufferResizes) + 1);
      if (!records.some((record) => record.attributeName === "data-render-count")) {
        canvas.dataset.unpaintedResizes = String(Number(canvas.dataset.unpaintedResizes) + 1);
      }
    });
    observer.observe(canvas, { attributes: true, attributeFilter: ["data-drawing-buffer-size", "data-render-count"] });
  });
  const expectScenePreserved = async () => {
    expect(await originalCanvas.evaluate((canvas) => canvas.isConnected)).toBe(true);
    await expect(scene).toHaveAttribute("data-scene-ready", "true");
    await expect.poll(async () => Number(await originalCanvas.getAttribute("data-buffer-resizes"))).toBeGreaterThan(0);
    expect(await originalCanvas.getAttribute("data-unpainted-resizes")).toBe("0");
  };
  await expect(pageTab(page, 0)).toHaveAttribute("aria-pressed", "true");
  await expect(view).toHaveAttribute("data-panel-collapsed", "false");
  const stripBox = await strip.boundingBox();
  const aiBox = await ai.boundingBox();
  if (!stripBox || !aiBox) throw new Error("Compare toolbar controls have no layout");
  expect(Math.abs(stripBox.y + stripBox.height / 2 - aiBox.y - aiBox.height / 2)).toBeLessThan(2);
  expect(stripBox.x + stripBox.width <= aiBox.x || aiBox.x + aiBox.width <= stripBox.x, "toolbar controls do not overlap").toBe(true);
  await pageTab(page, 1).click();
  await expect(view).toHaveAttribute("data-panel-collapsed", "true");
  await expect(pageTab(page, 1)).toHaveAttribute("aria-pressed", "true");
  await expectScenePreserved();
  await pageTab(page, 0).press("Enter");
  await expect(view).toHaveAttribute("data-panel-collapsed", "false");
  await expectScenePreserved();
  await pageTab(page, 1).click();
  await expect(pageTab(page, 1)).toHaveAttribute("aria-pressed", "true");
  await pageTab(page, 0).click();
  await ai.click();
  await expect(ai).toHaveAttribute("aria-pressed", "true");
  await expectScenePreserved();
  const prompt = page.getByRole("region", { name: "AI Analysis" }).filter({ visible: true });
  await expect(prompt).toBeVisible();
  const clearChat = page.getByRole("button", { name: "Clear chat", exact: true });
  await expect(clearChat).toBeVisible();
  const collapse = page.getByRole("button", { name: "Collapse AI Analysis", exact: true });
  const clearBox = await clearChat.boundingBox();
  const collapseBox = await collapse.boundingBox();
  if (!clearBox || !collapseBox) throw new Error("AI header actions have no layout");
  expect(Math.abs(clearBox.y + clearBox.height / 2 - collapseBox.y - collapseBox.height / 2)).toBeLessThan(2);
  await collapse.click();
  await expect(clearChat).toBeVisible();
  await page.getByRole("button", { name: "Expand AI Analysis", exact: true }).click();
  const cleared = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith(`/api/laps/${pair.lapA.id}/compare/${pair.lapB.id}/chat`));
  await clearChat.click();
  expect((await cleared).ok()).toBe(true);
  await expect(prompt).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("compare-toolbar-desktop.png"), animations: "disabled" });
  await page.getByRole("tab", { name: "Focus View", exact: true }).click();
  await expect(strip).toBeHidden();
  await expect(ai).toHaveAttribute("aria-pressed", "true");
  await expect(prompt).toBeVisible();
  await ai.click();
  await expect(prompt).toBeHidden();
  await page.getByRole("tab", { name: "Spectate", exact: true }).click();
  await expect(ai).toHaveAttribute("aria-pressed", "false");
  await expect(prompt).toBeHidden();
  // Spectate remounts on demand; resize only once it observes the wide viewport.
  await expect(scene).toHaveAttribute("data-scene-ready", "true");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pageTab(page, 0)).toHaveAttribute("aria-pressed", "true");
  await expect(view).toHaveAttribute("data-panel-collapsed", "false");
  await pageTab(page, 1).click();
  await expect(view).toHaveAttribute("data-panel-collapsed", "true");
  await pageTab(page, 0).click();
  await expect(view).toHaveAttribute("data-panel-collapsed", "false");
  await ai.click();
  await expect(ai).toHaveAttribute("aria-pressed", "true");
  await ai.click();
  await strip.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("compare-toolbar-narrow.png"), fullPage: true, animations: "disabled" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await cleanDisposable(request, disposable);
  }
});


test("Spectate categories filter channels and browser remembers the selected time window", async ({ page, request }) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, "fm-2023");
  await seedPages(request, [[TELEMETRY], [DATA]]);
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  const panel = page.getByRole("complementary", { name: "Telemetry", exact: true });
  const clock = page.locator("[data-spectate-playback]");
  await expect(panel).toBeVisible();
  await expect(page.getByText("Representative car model", { exact: true })).toHaveCount(0);
  const range = page.getByRole("combobox", { name: "Range", exact: true });
  const titleBox = await page.locator('[data-panel-header="spectate-telemetry-panel"]').boundingBox();
  const rangeBox = await range.boundingBox();
  expect(titleBox && rangeBox && Math.abs(titleBox.y + titleBox.height / 2 - rangeBox.y - rangeBox.height / 2) < 2).toBe(true);
  const original = await panel.locator("[data-channel-id]").evaluateAll((rows) => rows.map((row) => `${row.getAttribute("data-channel-id")}:${row.getAttribute("data-component")}`).sort());
  const tabs = panel.getByRole("tablist", { name: "Category", exact: true });
  await expect(tabs.getByRole("tab", { name: "All", exact: true })).toHaveCount(0);
  await expect(tabs.getByRole("tab", { name: "Inputs", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(panel.locator("[data-channel-id]").first()).toBeVisible();
  expect(await panel.locator("[data-channel-id]").evaluateAll((rows) => rows.every((row) => row.getAttribute("data-channel-id") === "comparison.time-delta" || row.getAttribute("data-channel-id")?.startsWith("inputs.")))).toBe(true);
  await tabs.getByRole("tab", { name: "Inputs", exact: true }).press("End");
  await tabs.getByRole("tab", { selected: true }).press("Home");
  await expect(tabs.getByRole("tab", { name: "Inputs", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await panel.locator("[data-channel-id]").evaluateAll((rows) => rows.map((row) => `${row.getAttribute("data-channel-id")}:${row.getAttribute("data-component")}`).sort())).toEqual(original);
  const before = await clock.getAttribute("data-time");
  await range.selectOption("5");
  await expect(panel.locator("[data-channel-id]").first()).toHaveAttribute("data-axis-start", "-5");
  expect(await panel.locator("[data-channel-id]").evaluateAll((rows) => rows.every((row) => row.getAttribute("data-axis-start") === "-5" && row.getAttribute("data-axis-end") === "5"))).toBe(true);
  expect(await clock.getAttribute("data-time")).toBe(before);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("spectate-chart-window-seconds"))).toBe("5");
  await pageTab(page, 1).click();
  await expect(page.locator(`#${TELEMETRY}`)).toHaveCount(0);
  await pageTab(page, 0).click();
  await expect(range).toHaveValue("5");
  await page.reload();
  await expect(range).toHaveValue("5");
  await expect(panel.locator("[data-channel-id]").first()).toHaveAttribute("data-axis-end", "5");
  await page.evaluate(() => localStorage.setItem("spectate-chart-window-seconds", "invalid"));
  await page.reload();
  await expect(range).toHaveValue("10");
  await expect(panel.locator("[data-channel-id]").first()).toHaveAttribute("data-axis-start", "-10");
  await expect(page.locator("[data-battery-mode-a]")).toHaveCount(0);
});

test("F1 scenery stays off unless selected, then starts before lap telemetry in Replay and Spectate", async ({ context, request, baseURL }) => {
  const laps = await getSeededLaps(request, "f1-2025");
  const lapA = laps.find(lap => lap.isValid)!;
  const lapB = laps.find(lap => lap.id !== lapA.id && lap.trackId === lapA.trackId && lap.carId === lapA.carId);
  expect(lapB, "second seeded F1 lap on the same track and car").toBeDefined();
  const pair = { lapA, lapB: lapB! };
  const replayPath = `/f125/sessions/${pair.lapA.sessionId}/replay/${pair.lapA.id}`;
  const pageAt = async (path: string, scenery: boolean) => {
    const page = await context.newPage();
    await page.addInitScript(on => localStorage.setItem("spectate-scenery", String(on)), scenery);
    await page.route("**/api/replay/f1-scene/car.glb", route => route.fulfill({ status: 404, json: { error: "F1 25 McLaren not installed" } }));
    const url = new URL(path, baseURL);
    url.hostname = "127.0.0.1";
    url.searchParams.set("forceWebGL", "true");
    return { page, href: url.href };
  };

  await test.step("Replay requests no installed scenery when scenery was not selected", async () => {
    const { page, href } = await pageAt(replayPath, false);
    const requests: string[] = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname.startsWith("/api/replay/f1-scene/venue")) requests.push(req.url());
    });
    await page.goto(href);
    await expect(page.locator("[data-replay-scene] canvas[data-renderer-backend]")).toBeVisible({ timeout: 30_000 });
    expect(requests).toEqual([]);
    await page.close();
  });

  for (const [view, path] of [["Replay", replayPath], ["Spectate", `/f125/compare?${compareQuery(pair)}&view=spectate`]] as const) await test.step(`${view} starts selected scenery before lap telemetry finishes`, async () => {
    const { page, href } = await pageAt(path, true);
    const gate = Promise.withResolvers<void>();
    await page.route("**/api/laps/*/semantic-telemetry*", async route => {
      await gate.promise;
      await route.continue();
    });
    const counts = { venue: 0, base: 0 };
    const meshes = new Map<string, number>();
    const stalled = Promise.withResolvers<void>();
    await fakeF1Scenery(page, stalled.promise);
    page.on("request", req => {
      const url = new URL(req.url());
      if (url.pathname === "/api/replay/f1-scene/venue") counts.venue++;
      if (/^\/api\/replay\/f1-scene\/resources\/[^/]+\/cell\/base$/.test(url.pathname)) counts.base++;
      if (/^\/api\/replay\/f1-scene\/resources\/[^/]+\/mesh\/\d+$/.test(url.pathname)) {
        meshes.set(url.pathname, (meshes.get(url.pathname) ?? 0) + 1);
      }
    });
    const venue = page.waitForResponse(res => {
      const url = new URL(res.url());
      return url.pathname === "/api/replay/f1-scene/venue" && url.searchParams.get("trackId") === pair.lapA.trackId;
    });
    try {
      await page.goto(href, { waitUntil: "domcontentloaded" });
      expect((await venue).ok()).toBe(true);
      await expect.poll(() => meshes.has(heldF1SceneMesh)).toBe(true);
    } finally {
      gate.resolve();
    }
    try {
      await expect(page.locator("[data-spectate-scene], [data-replay-scene]").first()).toBeVisible();
      const canvas = page.locator("canvas[data-evo-scene-visible=true]");
      await expect(canvas).toBeVisible({ timeout: 45_000 });
      await expect(canvas).not.toHaveAttribute("data-evo-scene-resident-cells", /(?:^| )base(?: |$)/);
      expect(counts).toEqual({ venue: 1, base: 1 });
      expect(meshes.get(heldF1SceneMesh)).toBe(1);
    } finally {
      stalled.resolve();
    }
    await page.close();
  });
});

test("F1 Spectate displays recorded string enum modes and keeps locked B motion registered", async ({ page, request }, testInfo) => {
  test.setTimeout(80_000);
  const pair = await getDistinctPair(request, "f1-2025");
  const [recordings] = await Promise.all([
    Promise.all([pair.lapA, pair.lapB].map(async (lap) => {
      const response = await request.get(`/api/laps/${lap.id}/semantic-telemetry?semanticIds=timing.current-lap,fuel.ers-deploy-mode`, { headers: { "X-Game-Id": "f1-2025" } });
      expect(response.ok()).toBe(true);
      return await response.json() as Replay;
    })),
    page.goto(`/f125/compare?${compareQuery(pair)}&view=spectate`),
  ]);
  const clock = page.locator("[data-spectate-playback]");
  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  const seek = page.getByRole("slider", { name: "Replay position" });
  await page.getByRole("switch", { name: "Lock cars to same track position" }).click();
  await seek.press("Home");
  await expect(clock).toHaveAttribute("data-time", "0");
  const rail = page.locator("[data-battery-mode-a]");
  await expect(rail).toHaveAttribute("data-battery-mode-a", recordedModeAt(recordings[0]!, 0));
  await expect(rail).toHaveAttribute("data-battery-mode-b", recordedModeAt(recordings[1]!, 0));
  expect(await rail.getAttribute("data-battery-mode-a")).not.toBe("unavailable");
  expect(await rail.getAttribute("data-battery-mode-b")).not.toBe("unavailable");
  const bounds = await seek.boundingBox();
  if (!bounds) throw new Error("F1 replay slider has no layout");
  const duration = Number(await clock.getAttribute("data-duration"));
  await seek.click({ position: { x: 8 + (bounds.width - 16) * 4.5 / duration, y: bounds.height / 2 } });
  await page.getByRole("switch", { name: "Lock cars to same track position" }).click();
  for (const [index, side] of ["a", "b"].entries()) {
    const time = Number(await clock.getAttribute(`data-${side}-time`));
    await expect(rail).toHaveAttribute(`data-battery-mode-${side}`, recordedModeAt(recordings[index]!, time));
  }
  await page.getByRole("button", { name: "Play replay" }).click();
  const motion = await scene.locator("canvas").first().evaluate((canvas) => new Promise<Array<{ time: number; ax: number; az: number; bx: number; bz: number }>>((resolve) => {
    const rows: Array<{ time: number; ax: number; az: number; bx: number; bz: number }> = [];
    const started = performance.now();
    let last = "";
    const collect = () => {
      const data = (canvas as HTMLCanvasElement).dataset;
      if (data.renderCount !== last && data.aX && data.bX) {
        last = data.renderCount ?? "";
        rows.push({ time: Number(data.renderTime), ax: Number(data.aX), az: Number(data.aZ), bx: Number(data.bX), bz: Number(data.bZ) });
      }
      if (performance.now() - started >= 1500 && rows.length > 10) resolve(rows); else requestAnimationFrame(collect);
    };
    requestAnimationFrame(collect);
  }));
  await page.getByRole("button", { name: "Pause replay" }).press("Enter");
  await expect(clock).toHaveAttribute("data-playing", "false");
  expect(motion.length, "recorded car movement reaches actual rendered frames").toBeGreaterThan(10);
  for (let index = 1; index < motion.length; index++) {
    const previous = motion[index - 1]!, current = motion[index]!;
    expect(current.time).toBeGreaterThanOrEqual(previous.time);
    const aStep = Math.hypot(current.ax - previous.ax, current.az - previous.az);
    const bStep = Math.hypot(current.bx - previous.bx, current.bz - previous.bz);
    expect(bStep, "B must not amplify coarse alignment-clock steps on this recorded straight").toBeLessThanOrEqual(aStep * 1.5 + 0.1);
  }
  await testInfo.attach("native-motion", { body: JSON.stringify(motion), contentType: "application/json" });
  await page.screenshot({ path: testInfo.outputPath("f1-spectate-desktop.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  const input = await page.getByRole("region", { name: "Driver input comparison" }).boundingBox();
  const overview = await page.getByRole("region", { name: "Circuit overview", exact: true }).boundingBox();
  const playback = await clock.boundingBox();
  if (!input || !overview || !playback) throw new Error("F1 responsive controls have no layout");
  expect(overview.y + overview.height).toBeLessThanOrEqual(input.y);
  expect(input.y + input.height).toBeLessThanOrEqual(playback.y);
  await expect(rail).toBeVisible();
  await rail.scrollIntoViewIfNeeded();
  await expect(rail).toBeInViewport();
  await seek.scrollIntoViewIfNeeded();
  await expect(seek).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("f1-spectate-narrow.png"), fullPage: true, animations: "disabled" });
});

test("3D toggle preferences persist across reloads and Replay/Spectate navigation", async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, "fm-2023");
  const replayUrl = `/fm23/sessions/${pair.lapA.sessionId}/replay/${pair.lapA.id}`;
  const compareUrl = `/fm23/compare?${compareQuery(pair)}&view=spectate`;
  const scene = page.locator("[data-spectate-scene]");
  const canvas = scene.locator("canvas").first();
  const model = scene.locator("[data-spectate-car-model-toggle]");
  const ready = async () => {
    await expect(scene).toHaveAttribute("data-scene-ready", "true");
    const open = await page.locator('[data-panel-toggle][aria-expanded="true"]').evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("data-panel-toggle")!));
    for (const id of open) await page.locator(`[data-panel-toggle="${id}"]`).click();
  };
  const restored = async (single: boolean, mode: string) => {
    await ready();
    await expect(model).toHaveAttribute("data-car-model-mode", mode);
    await expect(canvas).toHaveAttribute("data-car-model-mode", mode);
    await expect(scene.getByRole("switch", { name: "Circuit overview", exact: true })).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("region", { name: "Circuit overview", exact: true })).toHaveCount(0);
    await expect(scene.getByRole("switch", { name: single ? "Follow" : "Follow car A direction", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(scene.getByRole("switch", { name: "Tire Info", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(scene.locator("[data-tire-trail-mode]")).toHaveAttribute("data-tire-trail-mode", "short");
    await expect(scene.locator("[data-racing-line-mode]")).toHaveAttribute("data-racing-line-mode", "track");
    await expect(page.getByRole("toolbar", { name: "Focus mode", exact: true }).getByRole("button", { name: "Speed", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(canvas).toHaveAttribute("data-focus-mode", "speed");
  };
  await page.goto(replayUrl);
  await ready();
  await model.click();
  await model.click();
  await scene.getByRole("switch", { name: "Circuit overview", exact: true }).click();
  await scene.getByRole("switch", { name: "Follow", exact: true }).click();
  await scene.getByRole("switch", { name: "Tire Info", exact: true }).click();
  await scene.locator("[data-tire-trail-mode]").click();
  await expect(scene.locator("[data-tire-trail-mode]")).toHaveAttribute("data-tire-trail-mode", "short");
  await selectRacingLineMode(scene.locator("[data-racing-line-mode]"), "track");
  await page.getByRole("toolbar", { name: "Focus mode", exact: true }).getByRole("button", { name: "Speed", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-focus-mode", "speed");
  await page.reload();
  await restored(true, "wire");
  await page.goto(compareUrl);
  await restored(false, "wire");
  const positionLock = scene.getByRole("switch", { name: "Lock cars to same track position", exact: true });
  await expect(positionLock).toHaveAttribute("aria-checked", "true");
  await positionLock.click();
  await expect(positionLock).toHaveAttribute("aria-checked", "false");
  await model.click();
  await model.click();
  await expect(canvas).toHaveAttribute("data-car-model-mode", "hidden");
  await page.reload();
  await restored(false, "hidden");
  await expect(positionLock).toHaveAttribute("aria-checked", "false");
  await page.goto(replayUrl);
  await restored(true, "hidden");
  await page.goto(compareUrl);
  await restored(false, "hidden");
  await expect(positionLock).toHaveAttribute("aria-checked", "false");
  for (let step = 0; step < 32 && await canvas.getAttribute("data-native-view-visible") !== "true"; step++) {
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45);
    await page.mouse.wheel(0, -360);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  for (const side of ["a", "b"]) {
    await expect(canvas).toHaveAttribute(`data-${side}-car-visible`, "false");
    await expect(canvas).toHaveAttribute(`data-${side}-chassis-visible`, "true");
    await expect(canvas).toHaveAttribute(`data-${side}-tire-info-visible-count`, "4");
  }
  await page.screenshot({ path: testInfo.outputPath("persisted-3d-toggle-settings.png"), animations: "disabled" });
});

test("3D toggle preferences recover from invalid stored modes", async ({ page, request }) => {
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/sessions/${pair.lapA.sessionId}/replay/${pair.lapA.id}`);
  await expect(page.locator("[data-replay-scene]")).toHaveAttribute("data-scene-ready", "true");
  await page.evaluate(() => {
    localStorage.setItem("spectate-car-model-mode", '{"invalid":true}');
    localStorage.setItem("spectate-focus-mode", "future-mode");
    localStorage.setItem("spectate-tire-info", "invalid");
  });
  await page.reload();
  const scene = page.locator("[data-replay-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true");
  const model = scene.locator("[data-spectate-car-model-toggle]");
  await expect(model).toHaveAttribute("data-car-model-mode", "solid");
  await expect(scene.getByRole("switch", { name: "Tire Info", exact: true })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("toolbar", { name: "Focus mode", exact: true }).getByRole("button", { name: "Inputs", exact: true })).toHaveAttribute("aria-pressed", "true");
  await model.click();
  await expect(scene.locator("canvas").first()).toHaveAttribute("data-car-model-mode", "hidden");
  await page.reload();
  await expect(model).toHaveAttribute("data-car-model-mode", "hidden");
  await expect(scene.locator("canvas").first()).toHaveAttribute("data-car-model-mode", "hidden");
});

test("AMS2 Spectate renders animated suspension for both cars", async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  const laps = await getSeededLaps(request, "ams2");
  const lapA = laps.find(lap => lap.lapNumber === 4 && lap.lapTime > 60);
  const lapB = laps.find(lap => lap.sessionId === lapA?.sessionId && lap.lapNumber === 2);
  expect(lapA, "uploaded Polo race fixture needs lap four").toBeDefined();
  expect(lapB, "uploaded Polo race fixture needs lap two").toBeDefined();
  const pair = { lapA: lapA!, lapB: lapB! };
  await page.goto(`/ams2/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`);
  const canvas = page.locator("[data-spectate-scene] canvas").first();
  await expect(canvas).toHaveAttribute("data-scene-rendered", "true", { timeout: 60_000 });
  const seek = page.getByRole("slider", { name: "Replay position", exact: true });
  // These recorded laps are alongside one another here, so pair auto-fit allows close 3D inspection.
  await seek.fill("47.75");
  for (let step = 0; step < 24 && Math.min(Number(await canvas.getAttribute("data-a-model-pixels")), Number(await canvas.getAttribute("data-b-model-pixels"))) < 350; step++) {
    const bounds = await canvas.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x + bounds!.width * .65, bounds!.y + bounds!.height * .5);
    const before = await canvas.getAttribute("data-render-count");
    await page.mouse.wheel(0, -500);
    await expect.poll(() => canvas.getAttribute("data-render-count")).not.toBe(before);
  }
  for (const side of ["a", "b"]) await expect(canvas).toHaveAttribute(`data-${side}-suspension-visible-count`, "4");
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const initialPhi = Number(await canvas.getAttribute("data-camera-phi"));
  await page.mouse.move(bounds!.x + bounds!.width * .65, bounds!.y + bounds!.height * .5);
  await page.mouse.down();
  await page.mouse.move(bounds!.x + bounds!.width * .75, bounds!.y + bounds!.height * .32, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Number(await canvas.getAttribute("data-camera-phi"))).toBeGreaterThan(initialPhi + .1);
  for (const side of ["a", "b"]) await expect(canvas).toHaveAttribute(`data-${side}-suspension-visible-count`, "4");
  await page.screenshot({ path: testInfo.outputPath("ams2-suspension-pair.png"), animations: "disabled" });
  await page.getByRole("combobox", { name: "Playback speed" }).selectOption({ label: "0.25×" });
  const before = await canvas.evaluate(node => {
    const { aBodyHeave, bBodyHeave } = (node as HTMLCanvasElement).dataset;
    return [Number(aBodyHeave), Number(bBodyHeave)];
  });
  expect(before.every(Number.isFinite)).toBe(true);
  await page.getByRole("button", { name: "Play replay", exact: true }).click();
  for (const [index, side] of ["a", "b"].entries()) {
    await expect.poll(async () => {
      const value = await canvas.getAttribute(`data-${side}-body-heave`);
      return value !== null && Number.isFinite(Number(value)) && Number(value) !== before[index];
    }).toBe(true);
    await expect(canvas).toHaveAttribute(`data-${side}-suspension-visible-count`, "4");
  }
});

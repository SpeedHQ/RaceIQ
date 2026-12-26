import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases"
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers"
async function settle(page: Page, frames = 4) {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        const next = () => (--count <= 0 ? resolve() : requestAnimationFrame(next));
        requestAnimationFrame(next);
      }),
    frames,
  );
}

const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "fm-2023" && candidate.supportedFeatures.includes("compare"));
if (!game) throw new Error("Spectate camera acceptance requires seeded FM compare case");

test("Space activates focused Spectate controls and drives playback elsewhere", async ({ page, request }) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, game.gameId);
  await page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });
  const clock = page.locator("[data-spectate-playback]");
  const headingToggle = page.getByRole("switch", { name: "Follow car A direction", exact: true });
  await expect(headingToggle).toBeVisible({ timeout: 60_000 });
  // Software-rendered browser frames can be slow; keep playback away from
  // the lap end while checking held-key and focused-control behavior.
  await page.getByRole("combobox", { name: "Playback speed", exact: true }).selectOption("0.25");
  const position = page.getByRole("slider", { name: "Replay position" });
  await position.fill("0");
  // A focused range input has no native Space action, so the replay shortcut owns it.
  await position.focus();
  await page.keyboard.down("Space");
  await expect(clock).toHaveAttribute("data-playing", "true");
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await expect(clock).toHaveAttribute("data-playing", "true");
  await page.keyboard.press("Space");
  await expect(clock).toHaveAttribute("data-playing", "false");
  // Focused switches keep native Space activation instead of toggling playback.
  await headingToggle.focus();
  await page.keyboard.press("Space");
  await expect(headingToggle).toBeChecked();
  await expect(clock).toHaveAttribute("data-playing", "false");
  await page.keyboard.press("Space");
  await expect(headingToggle).not.toBeChecked();
  const positionLockToggle = page.getByRole("switch", { name: "Lock cars to same track position" });
  await expect(positionLockToggle).toBeChecked();
  await positionLockToggle.focus();
  await page.keyboard.press("Space");
  await expect(positionLockToggle).not.toBeChecked();
  await expect(clock).toHaveAttribute("data-playing", "false");
  await page.keyboard.press("Space");
  await expect(positionLockToggle).toBeChecked();
  // The focused play button activates natively, which toggles playback once per press.
  await page.getByRole("button", { name: "Play replay", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(clock).toHaveAttribute("data-playing", "true");
  await page.keyboard.press("Space");
  await expect(clock).toHaveAttribute("data-playing", "false");
  // Map markers are SVG elements, not HTMLElements, so the replay shortcut must exempt every Element.
  const marker = page.locator("[data-seek-distance]").nth(1);
  await expect(marker).toBeVisible();
  const seekDistance = await marker.getAttribute("data-seek-distance");
  expect(seekDistance).not.toBeNull();
  await marker.focus();
  await expect.poll(async () => page.evaluate(() => document.activeElement?.getAttribute("data-seek-distance") ?? null)).toBe(seekDistance);
  await page.keyboard.press("Space");
  await expect.poll(async () => Number(await clock.getAttribute("data-a-distance"))).toBeCloseTo(Number(seekDistance), 1);
  await expect(clock).toHaveAttribute("data-playing", "false");
});

test("Spectate toggles paired tire trails and seeks recorded sector splits", async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, game.gameId);
  await page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });
  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
  const canvas = scene.locator("canvas").first();
  await expect(canvas).toBeVisible();
  for (const side of ["a", "b"]) await expect(canvas).toHaveAttribute(`data-${side}-marker-visible`, "true");
  const toolbar = page.getByRole("toolbar", { name: "Follow car A direction", exact: true });
  await expect(toolbar).toHaveAttribute("aria-orientation", "vertical");
  const headingToggle = toolbar.getByRole("switch", { name: "Follow car A direction", exact: true });
  await expect(headingToggle).not.toHaveAttribute("title");
  await expect(headingToggle.locator("svg")).toBeVisible();
  await expect(headingToggle).toHaveText("");
  await expect(page.getByRole("switch", { name: "Lock cars to same track position" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Play replay", exact: true })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Replay position" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Playback speed", exact: true })).toBeVisible();
  const trails = scene.locator("[data-tire-trail-mode]");
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "off");
  const split = page.locator("[data-sector-split]").first();
  await expect(split).toBeVisible();
  const splitTime = Number(await split.getAttribute("data-split-time"));
  expect(splitTime).toBeGreaterThan(0);
  await split.click();
  await expect.poll(async () => Number(await page.locator("[data-spectate-playback]").getAttribute("data-time"))).toBeCloseTo(splitTime, 2);
  await trails.click();
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "short");
  for (let step = 0; step < 32 && (await canvas.getAttribute("data-native-view-visible") !== "true" || await canvas.getAttribute("data-zoom-blend") !== "0"); step++) {
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.48);
    await page.mouse.wheel(0, -360);
    await settle(page, 3);
  }
  await expect(canvas).toHaveAttribute("data-native-view-visible", "true");
  await expect(canvas).toHaveAttribute("data-zoom-blend", "0");
  for (const side of ["a", "b"]) await expect.poll(async () => Number(await canvas.getAttribute(`data-${side}-trail-count`))).toBeGreaterThan(0);
  await page.screenshot({ path: testInfo.outputPath("spectate-trails-sector-splits.png"), animations: "disabled" });
  await trails.focus();
  await page.keyboard.press("Enter");
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "full");
  for (const side of ["a", "b"]) await expect.poll(async () => Number(await canvas.getAttribute(`data-${side}-full-trail-count`))).toBeGreaterThan(256);
  for (const side of ["a", "b"]) await expect(canvas).toHaveAttribute(`data-${side}-trail-count`, "0");
  await trails.press("Enter");
  await expect(trails).toHaveAttribute("data-tire-trail-mode", "off");
  for (const side of ["a", "b"]) await expect(canvas).toHaveAttribute(`data-${side}-full-trail-count`, "0");
});

test("Spectate bottom balance follows both cars through playback and seeks", async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, game.gameId);
  await page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });
  const clock = page.locator("[data-spectate-playback]");
  const group = page.getByRole("group", { name: "Balance", exact: true });
  await expect(group).toBeVisible({ timeout: 60_000 });
  await page.getByRole("tab", { name: "Dynamics", exact: true }).click();
  const chart = page.locator("[data-channel-id='derived.balance'] canvas").first();
  await expect(chart).toBeVisible();
  const seek = page.getByRole("slider", { name: "Replay position" });
  const values: string[] = [];
  for (const target of [5, 20, 35]) {
    await seek.fill(String(target));
    await expect(clock).toHaveAttribute("data-playing", "false");
    for (const side of ["a", "b"]) {
      const output = group.locator(`[data-balance-side='${side}']`);
      await expect(output).toHaveAttribute("data-balance-state", /^(neutral|understeer|oversteer)$/);
      const raw = Number(await output.getAttribute("data-balance-value"));
      expect(Number.isFinite(raw)).toBe(true);
      await expect(chart).toHaveAttribute(`data-current-${side}`, raw.toFixed(2));
      values.push(String(raw));
    }
  }
  expect(new Set(values).size, "Balance changes with recorded driving, not a static badge").toBeGreaterThan(1);
  await page.getByRole("button", { name: "Play replay", exact: true }).click();
  await expect.poll(async () => Number(await clock.getAttribute("data-time"))).toBeGreaterThan(35.1);
  await page.getByRole("button", { name: "Pause replay", exact: true }).click();
  await page.getByRole("switch", { name: "Lock cars to same track position" }).click();
  await seek.fill("20");
  for (const side of ["a", "b"]) {
    const output = group.locator(`[data-balance-side='${side}']`);
    const raw = Number(await output.getAttribute("data-balance-value"));
    await expect(chart).toHaveAttribute(`data-current-${side}`, raw.toFixed(2));
  }
  await page.screenshot({ path: testInfo.outputPath("spectate-bottom-balance.png"), animations: "disabled" });
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(group).toBeVisible();
  for (const side of ["a", "b"]) {
    const output = group.locator(`[data-balance-side='${side}']`);
    await expect(output).toBeVisible();
    const box = await output.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(600);
  }
});

test("Spectate forwards native gestures and device pixel ratio changes", async ({ page, request }) => {
  test.setTimeout(60_000);
  const viewport = { width: 1440, height: 1000 };
  await page.setViewportSize(viewport);
  const pair = await getDistinctPair(request, game.gameId);
  await page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`, { waitUntil: "domcontentloaded" });
  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
  const canvas = scene.locator("canvas").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Spectate scene canvas has no layout");
  const x = Math.round(box.x + box.width * 0.52);
  const y = Math.round(box.y + box.height * 0.48);
  const readCamera = async (field: "theta" | "radius") => Number(await canvas.getAttribute(`data-camera-${field}`));
  const cdp = await page.context().newCDPSession(page);

  await canvas.evaluate((node) => {
    node.addEventListener("gotpointercapture", () => node.setAttribute("data-test-capture", "active"), { once: true });
    node.addEventListener("lostpointercapture", () => node.setAttribute("data-test-capture", "released"), { once: true });
  });
  const theta = await readCamera("theta");
  await page.mouse.move(x, y);
  await page.mouse.down();
  // The only move is outside the canvas; it must still orbit using native capture.
  expect(box.y).toBeGreaterThan(8);
  await page.mouse.move(x + 48, box.y - 8);
  await expect(canvas).toHaveAttribute("data-test-capture", "active");
  await expect.poll(async () => Math.abs(await readCamera("theta") - theta)).toBeGreaterThan(0.05);
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-test-capture", "released");

  const wheelRatio = async (modifiers: number) => {
    const before = await readCamera("radius");
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: -100, modifiers });
    await expect.poll(() => readCamera("radius")).toBeLessThan(before * 0.99);
    return (await readCamera("radius")) / before;
  };
  const plainWheel = await wheelRatio(0);
  await page.keyboard.down("Control");
  try {
    expect(await wheelRatio(2)).toBeCloseTo(plainWheel, 2);
  } finally {
    await page.keyboard.up("Control");
  }
  // The same Ctrl flag without a physical keydown is Chrome's trackpad pinch signal.
  expect(await wheelRatio(2)).toBeLessThan(plainWheel - 0.1);

  const touchPoints = (distance: number) => [{ x: x - distance, y, id: 1 }, { x: x + distance, y, id: 2 }];
  const beforePinch = await readCamera("radius");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchPoints(32) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchPoints(56) });
  await expect.poll(() => readCamera("radius")).toBeLessThan(beforePinch * 0.85);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  expect(await wheelRatio(0)).toBeCloseTo(plainWheel, 2);

  const bitmapRatio = () => canvas.evaluate(async (node) => {
    const bitmap = await createImageBitmap(node as HTMLCanvasElement);
    try {
      const { width, height } = node.getBoundingClientRect();
      return [bitmap.width / width, bitmap.height / height].map((ratio) => Math.round(ratio * 100) / 100);
    } finally {
      bitmap.close();
    }
  });
  const beforeDpr = await page.evaluate(() => window.devicePixelRatio);
  const afterDpr = Math.abs(beforeDpr - 1.5) < 0.01 ? 1 : 1.5;
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: afterDpr, mobile: false });
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(afterDpr, 3);
  await expect.poll(bitmapRatio).toEqual([afterDpr, afterDpr]);
  expect(await canvas.boundingBox()).toMatchObject({ width: box.width, height: box.height });

  await page.setViewportSize({ width: 1200, height: 900 });
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0).toBeLessThan(box.width);
  const resizedDpr = Number(Math.min(await page.evaluate(() => window.devicePixelRatio), 2).toFixed(2));
  await expect.poll(bitmapRatio).toEqual([resizedDpr, resizedDpr]);
  await cdp.detach();
});

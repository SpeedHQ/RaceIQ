import { expect, test, type Locator, type Page } from "@playwright/test";

import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";

const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "f1-2025")!;

async function openComparison(page: Page, request: Parameters<typeof getDistinctPair>[0]) {
  const pair = await getDistinctPair(request, game.gameId);
  await page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=compare`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#compare-category-motion")).toBeVisible({ timeout: 30_000 });
  await page.locator("#compare-category-motion").click();
  const chart = page.locator('[data-channel="motion.speed:"] .uplot');
  await expect(chart).toBeVisible();
  return chart;
}

type OverlayBounds = { x: number; y: number; width: number; height: number };
async function overlayBounds(overlay: Locator): Promise<OverlayBounds> {
  let settledBox: OverlayBounds | null = null;
  await expect.poll(
    async () => {
      const box = await overlay.boundingBox();
      settledBox = box !== null && box.width > 0 && box.height > 0 ? box : null;
      return settledBox !== null;
    },
    { timeout: 30_000, message: "comparison chart overlay must have settled bounds" },
  ).toBe(true);
  return settledBox!;
}

async function dragChart(page: Page, chart: Locator, startFraction: number, endFraction: number): Promise<void> {
  const overlay = chart.locator(".u-over");
  await expect(overlay).toBeVisible({ timeout: 30_000 });
  const box = await overlayBounds(overlay);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * startFraction, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * endFraction, y, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByTestId("compare-chart-column")).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
}
async function cursorDistance(chart: Locator, fraction: number): Promise<number> {
  const overlay = chart.locator(".u-over");
  await expect(overlay).toBeVisible({ timeout: 30_000 });
  const box = await overlayBounds(overlay);
  await overlay.hover({ position: { x: box.width * fraction, y: box.height / 2 } });
  const valueLocator = chart.locator(".u-legend .u-series").first().locator(".u-value");
  const parseValue = async () => Number((await valueLocator.textContent())?.replace(/[^0-9.-]/g, ""));
  await expect.poll(async () => {
    await overlay.hover({ position: { x: box.width * fraction, y: box.height / 2 } });
    return parseValue();
  }).toBeGreaterThanOrEqual(0);
  return parseValue();
}

async function visibleDistanceSpan(chart: Locator): Promise<number> {
  const low = await cursorDistance(chart, 0.1);
  const high = await cursorDistance(chart, 0.9);
  return Math.abs(high - low);
}

async function hoverAndAssertCursorMarkers(chart: Locator, fraction: number): Promise<string> {
  const overlay = chart.locator(".u-over");
  await expect(overlay).toBeVisible({ timeout: 30_000 });
  const overlayBox = await overlayBounds(overlay);
  await overlay.hover({ position: { x: overlayBox.width * fraction, y: overlayBox.height / 2 } });

  const markers = chart.locator(".u-cursor-pt");
  await expect.poll(
    async () => {
      const boxes = await markers.evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
        }),
      );
      return (
        boxes.length === 2 &&
        Math.abs(boxes[0].left - boxes[1].left) <= 1 &&
        boxes.every(
          (box) =>
            box.left >= overlayBox.x - box.width &&
            box.right <= overlayBox.x + overlayBox.width + box.width &&
            box.top >= overlayBox.y - box.height &&
            box.bottom <= overlayBox.y + overlayBox.height + box.height,
        )
      );
    },
    { message: "cursor markers settle within zoomed chart bounds" },
  ).toBe(true);
  const markerBoxes = await markers.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    }),
  );
  expect(Math.abs(markerBoxes[0].left - markerBoxes[1].left), "cursor markers share x position").toBeLessThanOrEqual(1);
  for (const markerBox of markerBoxes) {
    expect(Number.isFinite(markerBox.left)).toBe(true);
    expect(Number.isFinite(markerBox.top)).toBe(true);
    expect(Number.isFinite(markerBox.width)).toBe(true);
    expect(Number.isFinite(markerBox.height)).toBe(true);
    expect(markerBox.left).toBeGreaterThanOrEqual(overlayBox.x - markerBox.width);
    expect(markerBox.right).toBeLessThanOrEqual(overlayBox.x + overlayBox.width + markerBox.width);
    expect(markerBox.top).toBeGreaterThanOrEqual(overlayBox.y - markerBox.height);
    expect(markerBox.bottom).toBeLessThanOrEqual(overlayBox.y + overlayBox.height + markerBox.height);
  }
  const value = chart.locator(".u-legend .u-series").first().locator(".u-value");
  await expect.poll(async () => Number.isFinite(Number((await value.textContent())?.replace(/[^0-9.-]/g, "")))).toBe(true);
  return (await value.textContent()) ?? "";
}


test("Compare chart zoom: consecutive zooms, double-click steps back, click keeps range, hover markers stay aligned", async ({ page, request }) => {
  test.setTimeout(90_000);
  const chart = await openComparison(page, request);
  const fullSpan = await visibleDistanceSpan(chart);

  // Consecutive narrower zooms.
  await dragChart(page, chart, 0.2, 0.55);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeLessThan(fullSpan * 0.6);
  const first = { start: await cursorDistance(chart, 0.1), end: await cursorDistance(chart, 0.9) };
  const firstSpan = await visibleDistanceSpan(chart);

  await dragChart(page, chart, 0.3, 0.65);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeLessThan((first.end - first.start) * 0.6);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeLessThan(firstSpan * 0.6);
  const second = { start: await cursorDistance(chart, 0.1), end: await cursorDistance(chart, 0.9) };
  const secondSpan = await visibleDistanceSpan(chart);

  expect(second.start).toBeGreaterThan(first.start);
  expect(second.end).toBeLessThan(first.end);
  expect(secondSpan).toBeLessThan(firstSpan);
  expect(firstSpan).toBeLessThan(fullSpan);

  // Double-click steps back one zoom level at a time.
  await chart.locator(".u-over").dblclick({ position: { x: 300, y: 60 } });
  await expect.poll(() => visibleDistanceSpan(chart)).toBeGreaterThanOrEqual(firstSpan * 0.9);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeLessThanOrEqual(firstSpan * 1.1);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeGreaterThan(secondSpan);
  expect(await visibleDistanceSpan(chart)).toBeLessThan(fullSpan * 0.9);

  await chart.locator(".u-over").dblclick({ position: { x: 300, y: 60 } });
  await expect.poll(() => visibleDistanceSpan(chart)).toBeGreaterThanOrEqual(fullSpan * 0.9);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeLessThanOrEqual(fullSpan * 1.1);

  await chart.locator(".u-over").dblclick({ position: { x: 300, y: 60 } });
  const afterThirdDoubleClick = await visibleDistanceSpan(chart);
  expect(afterThirdDoubleClick).toBeGreaterThanOrEqual(fullSpan * 0.9);
  expect(afterThirdDoubleClick).toBeLessThanOrEqual(fullSpan * 1.1);

  // A click keeps the visible zoom range.
  await dragChart(page, chart, 0.2, 0.55);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeLessThan(fullSpan * 0.6);
  const clickedSpan = await visibleDistanceSpan(chart);
  await chart.locator(".u-over").click({ position: { x: 300, y: 60 } });
  expect(await visibleDistanceSpan(chart)).toBeCloseTo(clickedSpan, 0);
  await chart.locator(".u-over").dblclick({ position: { x: 300, y: 60 } });
  await expect.poll(() => visibleDistanceSpan(chart)).toBeGreaterThanOrEqual(fullSpan * 0.9);

  // Hover markers stay aligned with the zoomed chart.
  await dragChart(page, chart, 0.24, 0.68);
  await expect.poll(() => visibleDistanceSpan(chart)).toBeLessThan(fullSpan * 0.6);
  const legendValues = [];
  for (const fraction of [0.2, 0.5, 0.8]) {
    legendValues.push(await hoverAndAssertCursorMarkers(chart, fraction));
  }
  expect(new Set(legendValues).size).toBeGreaterThan(1);
});

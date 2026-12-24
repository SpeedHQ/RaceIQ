import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

const SCHEMA_ID = "e2e-driver-risk";

const schema = {
  type: "telemetry-schema",
  protocolVersion: 1,
  schemaId: SCHEMA_ID,
  simulator: "ac-evo",
  catalogVersion: "e2e",
  catalogHash: "e2e",
  catalogSchemaVersion: "1",
  parserVersion: "e2e",
  resolverVersion: "e2e",
  derivationVersion: "e2e",
  definitions: ["timing.gap-ahead-ms", "timing.gap-behind-ms"].map((semanticId) => ({
    semanticId, unit: "ms", mappingStatus: "direct", schemaVersion: "1", limitations: [],
  })),
};

const RGB = {
  clean: "rgb(34, 197, 94)",
  low: "rgb(234, 179, 8)",
  medium: "rgb(249, 115, 22)",
  high: "rgb(239, 68, 68)",
} as const;

type Level = keyof typeof RGB;

const riskyCar = (carId: string, level: Exclude<Level, "clean">) => ({
  carId,
  level,
  incidentCount: level === "high" ? 3 : level === "medium" ? 1 : 0,
  trackCutCount: level === "low" ? 1 : level === "medium" ? 1 : 0,
  driverName: null,
  carNumber: null,
});

const neighbour = (carId: string, gapS: number) => ({ carId, gapS, direction: null, closingSPerLap: null, closingSPerS: null, pace: null });

function gapTrend(overrides: Record<string, unknown>) {
  return {
    version: 1,
    state: "live",
    ahead: null,
    behind: null,
    carsAhead: [],
    trafficAhead: [],
    carsCloseAhead: 0,
    incidents: [],
    riskTracked: true,
    riskyCars: [],
    playerPace: null,
    fastestLap: null,
    ...overrides,
  };
}

const radar = {
  version: 1,
  source: "positions",
  state: "live",
  rangeM: 18,
  player: { lengthM: 4.6, widthM: 1.9 },
  beepFarM: 13.5,
  cars: [
    { id: "1", forwardM: 8, rightM: -3, headingRad: 0, alongside: "none" },
    { id: "2", forwardM: -6, rightM: 3, headingRad: 0, alongside: "none" },
    { id: "3", forwardM: 12, rightM: 0, headingRad: 0, alongside: "none" },
    { id: "4", forwardM: -12, rightM: 0, headingRad: 0, alongside: "none" },
  ],
  left: 0,
  right: 0,
};

let sequence = 0;
function frame(context: unknown) {
  sequence += 1;
  return JSON.stringify({
    type: "telemetry-frame",
    protocolVersion: 1,
    schemaId: SCHEMA_ID,
    streamId: "e2e-driver-risk",
    sessionId: 1,
    sequence,
    observedAt: { domain: "session", milliseconds: sequence * 100 },
    receivedAtMs: sequence * 100,
    values: [1500, 2250],
    context,
  });
}

async function openOverlay(page: Page, widget: "relative" | "radar"): Promise<(context: unknown, ready: () => Promise<void>) => Promise<void>> {
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
    sockets.push(ws);
  });
  await page.goto(`/overlay?widget=${widget}`, { waitUntil: "domcontentloaded" });
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  return async (context, ready) => {
    await expect(async () => {
      for (const socket of sockets) {
        socket.send(JSON.stringify(schema));
        socket.send(frame(context));
      }
      await ready();
    }).toPass({ timeout: 20_000 });
  };
}

const markers = (page: Page) => page.getByRole("img", { name: /^Risk: / });

async function markerColor(page: Page, name: string): Promise<string> {
  return page.getByRole("img", { name }).evaluate((element) => getComputedStyle(element).backgroundColor);
}

test("relative widget shows a coloured risk marker per graded neighbour and none when untracked", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  const send = await openOverlay(page, "relative");
  const hasMarkers = (count: number) => async () => {
    await expect(markers(page)).toHaveCount(count, { timeout: 1_000 });
  };

  await send({ gapTrend: gapTrend({ ahead: neighbour("1", 1.5), behind: neighbour("2", 2.25), riskyCars: [riskyCar("1", "high")] }) }, hasMarkers(2));
  await expect(page.getByRole("img", { name: "Risk: high" })).toHaveAttribute("title", "Risk: high");
  expect(await markerColor(page, "Risk: high")).toBe(RGB.high);
  expect(await markerColor(page, "Risk: clean")).toBe(RGB.clean);

  await send({ gapTrend: gapTrend({ ahead: neighbour("1", 1.5), behind: neighbour("2", 2.25), riskyCars: [riskyCar("1", "medium"), riskyCar("2", "low")] }) }, async () => {
    await expect(page.getByRole("img", { name: "Risk: medium" })).toBeVisible({ timeout: 1_000 });
  });
  expect(await markerColor(page, "Risk: medium")).toBe(RGB.medium);
  expect(await markerColor(page, "Risk: low")).toBe(RGB.low);

  await send({ gapTrend: gapTrend({ ahead: neighbour("1", 1.5), behind: neighbour("2", 2.25), riskTracked: false }) }, hasMarkers(0));
  await expect(page.getByText("Ahead")).toBeVisible();

  expect(browserErrors.errors).toEqual([]);
});

test("radar draws risk rings for low, medium and high cars only", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  const send = await openOverlay(page, "radar");
  const rings = page.getByTestId("radar-risk-ring");

  await send({ radar, gapTrend: gapTrend({ riskyCars: [riskyCar("1", "high"), riskyCar("2", "medium"), riskyCar("3", "low")] }) }, async () => {
    await expect(rings).toHaveCount(3, { timeout: 1_000 });
  });
  await expect(page.getByTestId("radar-range-ring")).toHaveAttribute("r", "18");
  for (const level of ["high", "medium", "low"] as const) {
    const stroke = await page.locator(`[data-testid="radar-risk-ring"][data-risk="${level}"]`).evaluate((element) => getComputedStyle(element).stroke);
    expect(stroke).toBe(RGB[level]);
  }

  await send({ radar: { ...radar, rangeM: 27, beepFarM: 20.25 }, gapTrend: gapTrend({ riskTracked: false }) }, async () => {
    await expect(rings).toHaveCount(0, { timeout: 1_000 });
  });
  await expect(page.getByTestId("radar-range-ring")).toHaveAttribute("r", "27");

  expect(browserErrors.errors).toEqual([]);
});

import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

const SCHEMA_ID = "e2e-lap-pace";

const schema = {
  type: "telemetry-schema",
  protocolVersion: 1,
  schemaId: SCHEMA_ID,
  simulator: "acc",
  catalogVersion: "e2e",
  catalogHash: "e2e",
  catalogSchemaVersion: "1",
  parserVersion: "e2e",
  resolverVersion: "e2e",
  derivationVersion: "e2e",
  definitions: [],
};

type Pace = { lastLapS: number | null; bestLapS: number | null; lastLapDeltaS: number | null; bestLapDeltaS: number | null; source: "native" | "derived" };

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
    riskyCars: [],
    playerPace: null,
    fastestLap: null,
    ...overrides,
  };
}

function neighbour(carId: string, gapS: number, pace: Pace | null) {
  return { carId, gapS, direction: null, closingSPerLap: null, closingSPerS: null, pace };
}

let sequence = 0;
function frame(gapTrendContext: unknown) {
  sequence += 1;
  return JSON.stringify({
    type: "telemetry-frame",
    protocolVersion: 1,
    schemaId: SCHEMA_ID,
    streamId: "e2e-lap-pace",
    sessionId: 1,
    sequence,
    observedAt: { domain: "session", milliseconds: sequence * 100 },
    receivedAtMs: sequence * 100,
    values: [],
    context: { gapTrend: gapTrendContext },
  });
}

async function openLive(page: Page): Promise<(gapTrendContext: unknown) => Promise<void>> {
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
    sockets.push(ws);
  });
  await page.goto("/live", { waitUntil: "domcontentloaded" });
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  return async (gapTrendContext) => {
    await expect(async () => {
      for (const socket of sockets) {
        socket.send(JSON.stringify(schema));
        socket.send(frame(gapTrendContext));
      }
      await expect(page.locator("[data-live-dashboard-layout]")).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
  };
}

test("lap pace panel shows neighbour, player and fastest lap values with derived label", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  const send = await openLive(page);
  const panel = page.getByTestId("lap-pace-panel");

  await send(gapTrend({
    ahead: neighbour("1", 1.2, { lastLapS: 92.318, bestLapS: 91.874, lastLapDeltaS: -0.412, bestLapDeltaS: -0.306, source: "native" }),
    behind: neighbour("3", 1.5, { lastLapS: 93.271, bestLapS: 92.455, lastLapDeltaS: 0.541, bestLapDeltaS: 0.275, source: "native" }),
    playerPace: { lastLapS: 92.73, bestLapS: 92.18, lastLapDeltaS: null, bestLapDeltaS: null, source: "native" },
    fastestLap: { carId: "7", name: "A. Rossi", lapS: 91.402, isPlayer: false, scope: "class", source: "native" },
  }));

  await expect(panel).toBeVisible();
  await expect(page.getByTestId("lap-pace-ahead-last")).toHaveText("1:32.318");
  await expect(page.getByTestId("lap-pace-ahead-last-delta")).toHaveText("−0.412");
  await expect(page.getByTestId("lap-pace-ahead-last-delta")).toHaveClass(/text-status-success/);
  await expect(page.getByTestId("lap-pace-behind-best")).toHaveText("1:32.455");
  await expect(page.getByTestId("lap-pace-behind-last-delta")).toHaveText("+0.541");
  await expect(page.getByTestId("lap-pace-behind-last-delta")).toHaveClass(/text-status-danger/);
  await expect(page.getByTestId("lap-pace-player-last")).toHaveText("1:32.730");
  await expect(page.getByTestId("lap-pace-fastest-time")).toHaveText("1:31.402");
  await expect(page.getByTestId("lap-pace-fastest-holder")).toHaveText("A. Rossi");
  await expect(page.getByTestId("lap-pace-fastest")).toContainText("class");
  await expect(page.getByTestId("lap-pace-derived-badge")).toHaveCount(0);

  await send(gapTrend({
    ahead: neighbour("1", 1.2, { lastLapS: 92.1, bestLapS: null, lastLapDeltaS: null, bestLapDeltaS: null, source: "derived" }),
    playerPace: { lastLapS: 92.73, bestLapS: 92.18, lastLapDeltaS: null, bestLapDeltaS: null, source: "native" },
    fastestLap: { carId: null, name: null, lapS: 92.18, isPlayer: true, scope: "overall", source: "native" },
  }));

  await expect(page.getByTestId("lap-pace-derived-badge")).toHaveText("Timed by RaceIQ");
  await expect(page.getByTestId("lap-pace-ahead-best")).toHaveText("—");
  await expect(page.getByTestId("lap-pace-ahead-last-delta")).toHaveText("—");
  await expect(page.getByTestId("lap-pace-behind-last")).toHaveText("—");
  await expect(page.getByTestId("lap-pace-fastest-holder")).toHaveText("You");
  await expect(page.getByTestId("lap-pace-fastest")).toContainText("overall");
  expect(browserErrors.errors).toEqual([]);
});

test("lap pace panel is hidden when no pace data exists", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  const send = await openLive(page);

  await send(gapTrend({ fastestLap: { carId: "7", name: "A. Rossi", lapS: 91.402, isPlayer: false, scope: "overall", source: "native" } }));
  await expect(page.getByTestId("lap-pace-panel")).toBeVisible();

  await send(gapTrend({ ahead: neighbour("1", 1.2, null), behind: neighbour("3", 1.5, null) }));
  await expect(page.getByTestId("lap-pace-panel")).toHaveCount(0);
  expect(browserErrors.errors).toEqual([]);
});

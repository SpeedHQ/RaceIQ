import { expect, test, type WebSocketRoute } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

const marker = {
  lapTimeS: 90,
  nextBrake: { distanceToM: 45, marker: { lapDistanceM: 120, entrySpeedMps: 50, minSpeedMps: 20 } },
  nextThrottle: { distanceToM: 55, marker: { lapDistanceM: 130, pickupSpeedMps: 20, minSpeedMps: 18 } },
  lastBrake: null, lastThrottle: null, lastSegment: null,
};

test("live practice uses the shared picker, applies pins only to their selected lap, and hides in race", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  const sockets: WebSocketRoute[] = [];
  const pinnedRequests: unknown[] = [];
  await page.routeWebSocket(/\/ws(\?|$)/, (ws) => { sockets.push(ws); });
  await page.route("**/api/practice/references?*", (route) => route.fulfill({
    json: { candidates: [{ id: 7, lapTime: 90, createdAt: "2026-04-09T21:34:10Z" }] },
  }));
  await page.route("**/api/practice/references/pin", (route) => {
    pinnedRequests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ready: true } });
  });
  await page.goto("/live", { waitUntil: "domcontentloaded" });
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  const panel = page.getByRole("region", { name: "Reference", exact: true });
  const choice = panel.getByRole("combobox", { name: "Reference: Reference", exact: true });
  const brake = panel.getByRole("region", { name: "Brake points", exact: true });
  let sequence = 0;
  function send(practiceReferencesAvailable: boolean, carId = "41") {
    for (const socket of sockets) {
      socket.send(JSON.stringify({
        type: "status", detectedGame: { id: "acc", name: "ACC" }, currentSession: { id: 1, trackId: "20", carId },
        telemetryPps: 20, udpPps: 20, isRaceOn: true, droppedPackets: 0, udpPort: 5301,
      }));
      socket.send(JSON.stringify({
        type: "telemetry-schema", protocolVersion: 1, schemaId: "practice-e2e", simulator: "acc",
        catalogVersion: "e2e", catalogHash: "e2e", catalogSchemaVersion: "1",
        parserVersion: "e2e", resolverVersion: "e2e", derivationVersion: "e2e", definitions: [],
      }));
      socket.send(JSON.stringify({
        type: "telemetry-frame", protocolVersion: 1, schemaId: "practice-e2e", streamId: "practice-e2e",
        sessionId: 1, sequence: ++sequence, observedAt: { domain: "session", milliseconds: sequence * 100 },
        receivedAtMs: sequence * 100, values: [],
        context: { inputMarkers: {
          available: true, practiceReferencesAvailable,
          references: { last: marker, "next-step": marker, "fastest-local": marker },
          pinnedReferences: { 7: marker, 8: { ...marker, nextBrake: { ...marker.nextBrake, distanceToM: 99 } } },
        } },
      }));
    }
  }
  await expect(async () => { send(true); await expect(choice).toBeVisible({ timeout: 1000 }); }).toPass({ timeout: 12_000 });
  await choice.selectOption("next-step");
  await expect(async () => { send(true); await expect(panel.locator("span").filter({ hasText: /^Next step \(0\.4% faster\)$/ }).first()).toBeVisible({ timeout: 1000 }); }).toPass({ timeout: 12_000 });

  await choice.selectOption("pinned");
  const pin = panel.getByRole("combobox", { name: "Pinned lap", exact: true });
  await expect(pin.getByRole("option", { name: /#7/ })).toHaveCount(1);
  await pin.selectOption("7");
  await expect.poll(() => pinnedRequests).toContainEqual({ trackId: "20", carId: "41", lapId: 7 });
  await expect(async () => {
    send(true);
    await expect(brake.getByText("45 m", { exact: true }), await panel.innerText()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 12_000 });
  await expect(panel.getByText(/99 m/)).toHaveCount(0);

  send(false);
  await expect(panel).toHaveCount(0);
  await expect(async () => { send(true); await expect(choice).toHaveValue("pinned", { timeout: 1000 }); }).toPass({ timeout: 12_000 });
  await expect(async () => { send(true, "42"); await expect(choice).toHaveValue("last", { timeout: 1000 }); }).toPass({ timeout: 12_000 });
  expect(browserErrors.errors).toEqual([]);
});

import { expect, test, type BrowserContext, type Route, type WebSocketRoute } from "@playwright/test";
import type { ClassificationMigrationRecording, ClassificationMigrationStatus } from "@raceiq/shared/racing/laps/classification-migration";

// Migration UI states come from fixture API responses: the upgrade itself is covered by the backend classification migration e2e suite.
const idleProgress = { status: "idle", done: 0, total: 0, migrated: 0, failed: 0, error: null } as const;

function migrationApi(context: BrowserContext) {
  const state = {
    layoutFiles: 0,
    statusAvailable: true,
    // Above any real server revision, so the seeded server's own snapshots never replace the fixture.
    status: {
      version: 1, revision: 1_000_000, status: "attention", total: 3, pending: 0, running: 0,
      completed: 2, limited: 0, failed: 1, aggregatesPending: false,
    } as ClassificationMigrationStatus,
    recordings: [
      { recordingId: "missing-source", sessionIds: [], state: "failed", reason: "missing_source", retryable: true },
    ] as ClassificationMigrationRecording[],
    trackLapRequests: 0,
  };
  const sockets = new Set<WebSocketRoute>();
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  return {
    state,
    async install() {
      await context.routeWebSocket("**/ws", (socket) => {
        sockets.add(socket);
        socket.onClose(() => sockets.delete(socket));
      });
      await context.route("**/api/storage/layout-migration", (route) => json(route, {
        directory: "C:\\RaceIQ\\recordings", destinationDirectory: null,
        fileCount: state.layoutFiles, sessionCount: state.layoutFiles,
        progress: { ...idleProgress, phase: null },
      }));
      // No sparse recordings to split, so the split dialog never competes with the classification dock.
      await context.route("**/api/storage/split-migration", (route) => json(route, { sessionCount: 0, progress: idleProgress }));
      await context.route("**/api/sessions/classification-migration-status", (route) =>
        state.statusAvailable ? json(route, state.status) : json(route, { error: "unavailable" }, 503));
      await context.route("**/api/sessions/classification-migration-recordings*", (route) =>
        json(route, { revision: state.status.revision, recordings: state.recordings, nextCursor: null }));
      await context.route("**/api/sessions/classification-migration-retry", (route) => {
        const { recordingId } = route.request().postDataJSON() as { recordingId: string };
        state.recordings = [];
        state.status = { ...state.status, revision: state.status.revision + 1, status: "complete", completed: 3, failed: 0 };
        return json(route, { recordingId, state: "pending" });
      });
      await context.route("**/api/tracks/*/all-laps*", (route) => {
        state.trackLapRequests++;
        const processing = { state: "ready", stage: null, error: null };
        const lap = { carId: "0", carName: "Fixture car", carClass: "F1", pi: 0, createdAt: "2026-12-01T12:00:00Z", sectorTimes: null, isValid: true, processing };
        return json(route, [
          // A race session whose only laps are non-pace, beside a qualifying session with one pace lap.
          { ...lap, lapId: 9001, lapNumber: 1, lapTime: 70, sessionId: 9001, classification: "grid_start" },
          { ...lap, lapId: 9002, lapNumber: 2, lapTime: 71, sessionId: 9001, classification: "caution" },
          { ...lap, lapId: 9003, lapNumber: 1, lapTime: 90, sessionId: 9002, classification: "pace" },
        ]);
      });
    },
    send(message: object) {
      for (const socket of sockets) socket.send(JSON.stringify(message));
    },
    async disconnect() {
      await Promise.all([...sockets].map((socket) => socket.close()));
    },
  };
}

test("migration dialogs keep priority, report limited results, and repair through feature Retry", async ({ page }) => {
  const api = migrationApi(page.context());
  await api.install();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "domcontentloaded" });

  const dock = page.getByRole("dialog", { name: "Historical lap classification" });
  await expect(dock).toBeVisible();
  await dock.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dock).toBeHidden();

  const trackPage = await page.context().newPage();
  try {
    for (const width of [390, 1440]) {
      await trackPage.setViewportSize({ width, height: 900 });
      await trackPage.goto("/f125/tracks/0/laps", { waitUntil: "domcontentloaded" });
      const race = trackPage.getByRole("button", { name: "Race", exact: true }).filter({ visible: true });
      const quali = trackPage.getByRole("button", { name: "Quali", exact: true }).filter({ visible: true });
      await race.click();
      await expect(trackPage.getByText("No laps recorded yet", { exact: true })).toBeVisible();
      await quali.click();
      await expect(trackPage.getByText("No laps recorded yet", { exact: true })).toBeHidden();
      await expect(trackPage.getByText("Best", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    }

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Diagnostics", exact: true }).click();
    const maintenance = page.locator('section[aria-labelledby="classification-migration-heading"]');
    await expect(maintenance).toContainText("Source file missing");
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await maintenance.scrollIntoViewIfNeeded();
      expect(await maintenance.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    }

    api.state.statusAvailable = false;
    await maintenance.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(maintenance.getByRole("alert")).toHaveText("Could not refresh migration status. Last known status is shown.");
    await expect(maintenance).toContainText("Source file missing");
    api.state.statusAvailable = true;
    await maintenance.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(maintenance.getByRole("alert")).toBeHidden();

    const retry = maintenance.getByRole("button", { name: /^Retry / }).first();
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(maintenance.getByRole("button", { name: /^Retry / })).toHaveCount(0);
    await expect(maintenance).not.toContainText("Source file missing");

    // Reprocessed laps and a reconnect both refresh the open track lap list.
    const beforeReprocess = api.state.trackLapRequests;
    api.send({ type: "lap-reprocessed" });
    await expect.poll(() => api.state.trackLapRequests).toBeGreaterThan(beforeReprocess);
    const beforeReconnect = api.state.trackLapRequests;
    await api.disconnect();
    await expect.poll(() => api.state.trackLapRequests, { timeout: 30_000 }).toBeGreaterThan(beforeReconnect);
  } finally {
    await trackPage.close();
  }

  api.state.layoutFiles = 2;
  await page.reload({ waitUntil: "domcontentloaded" });
  const layout = page.getByRole("dialog", { name: "Organize your recordings" });
  await expect(layout).toBeVisible();
  await expect(dock).toBeHidden();
  await layout.getByRole("button", { name: "Later", exact: true }).click();
  await expect(dock).toBeVisible();
});

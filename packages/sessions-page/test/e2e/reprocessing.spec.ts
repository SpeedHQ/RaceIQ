import { expect, type Page, test } from "@playwright/test";

async function mockSocket(page: Page) {
  let sendToPage: ((message: string) => void) | null = null;
  const { promise: ready, resolve: markReady } = Promise.withResolvers<void>();

  await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
    sendToPage = (message) => socket.send(message);
    markReady();
  });

  const send = (payload: object) => {
    if (!sendToPage) throw new Error("Mock WebSocket is not connected");
    sendToPage(JSON.stringify(payload));
  };

  return {
    ready,
    sendStale(sessionCount: number) {
      send({ type: "stale-lap-detection", sessionCount, currentVersion: "test" });
    },
    sendProgress(done: number, total: number, failed = 0) {
      send({ type: "lap-reprocess-progress", done, total, failed });
    },
  };
}

async function openRoot(page: Page) {
  await page.clock.install();
  // Seeded data would otherwise open the unrelated historical-classification dialog over the card.
  await page.route("**/api/sessions/classification-migration-status", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      version: 1, revision: 1_000_000, status: "complete", total: 0, pending: 0, running: 0,
      completed: 0, limited: 0, failed: 0, aggregatesPending: false,
    }),
  }));
  const socket = await mockSocket(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Latest Activity" })).toBeVisible();
  await socket.ready;
  return socket;
}

test("progress messages drive the card and it hides itself after completion", async ({ page }) => {
  const socket = await openRoot(page);

  socket.sendProgress(0, 2);
  const running = page.getByRole("status", { name: "Reprocessing sessions…" });
  await expect(running).toBeVisible();
  await expect(running.getByText("0 of 2 sessions processed.")).toBeVisible();
  await expect(running.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  await expect(running.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "2");
  await expect(running.getByRole("button")).toHaveCount(0);

  socket.sendProgress(1, 2);
  await expect(running.getByText("1 of 2 sessions processed.")).toBeVisible();
  await expect(running.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");

  socket.sendProgress(2, 2);
  const complete = page.getByRole("status", { name: "Reprocessing complete" });
  await expect(complete).toBeVisible();
  await expect(complete.getByText("All sessions updated.")).toBeVisible();
  await expect(complete.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Reparse/ })).toHaveCount(0);

  await page.clock.fastForward(6000);
  await expect(complete).toBeHidden();
});

test("partial failure stays visible until closed", async ({ page }) => {
  const socket = await openRoot(page);

  socket.sendProgress(0, 2);
  socket.sendProgress(2, 2, 1);

  const card = page.getByRole("status", { name: "Reprocessing complete" });
  await expect(card).toBeVisible();
  await expect(card.getByText("1 of 2 sessions could not be updated.")).toBeVisible();

  await page.clock.fastForward(6000);
  await expect(card).toBeVisible();

  await card.getByRole("button", { name: "Close" }).click();
  await expect(card).toBeHidden();
});

test("a stale-lap-detection message alone shows nothing at root", async ({ page }) => {
  const socket = await openRoot(page);

  socket.sendStale(1);

  await expect(page.getByRole("status", { name: /^Reprocessing/ })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Reparse/ })).toHaveCount(0);
});

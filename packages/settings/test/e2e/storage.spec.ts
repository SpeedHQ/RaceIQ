import { expect, test } from "@playwright/test";

import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

// The default test timeout; the settings project allows more for its other specs.
test.describe.configure({ timeout: 50_000 });

test("storage renders true-empty and recovers from controlled API error", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.route("**/api/storage/sessions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        total: 0,
        binCount: 0,
        gzCount: 0,
        totalBytes: 0,
        binBytes: 0,
        gzBytes: 0,
        byGame: {},
        diskTotal: 0,
        diskFree: 0,
      }),
    });
  });
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Recording" }).click();
    await page.getByRole("tab", { name: "Storage" }).click();
    await expect(page.getByText("No recording files yet.")).toBeVisible();

    await page.unroute("**/api/storage/sessions");
    await page.route("**/api/storage/sessions", async (route) => {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "seeded failure" }) });
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Recording" }).click();
    await page.getByRole("tab", { name: "Storage" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Failed to load storage stats." })).toBeVisible();

    await page.unroute("**/api/storage/sessions");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Recording" }).click();
    await page.getByRole("tab", { name: "Storage" }).click();
    await expect(page.getByText("Total size")).toBeVisible();
    expect(
      browserErrors.errors.filter(
        (error) => !error.includes("/api/storage/sessions") && error !== "console.error: Failed to load resource: the server responded with a status of 503 (Service Unavailable)",
      ),
    ).toEqual([]);
  } finally {
    await page.unroute("**/api/storage/sessions");
  }
});

test("compression conflict is announced and can be retried", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/storage/sessions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        total: 1,
        binCount: 1,
        gzCount: 0,
        totalBytes: 1024,
        binBytes: 1024,
        gzBytes: 0,
        byGame: {},
        diskTotal: 0,
        diskFree: 0,
      }),
    });
  });
  await page.route("**/api/storage/compress", async (route) => {
    attempts++;
    await route.fulfill({
      status: attempts === 1 ? 409 : 200,
      contentType: "application/json",
      body: JSON.stringify(attempts === 1
        ? { code: "MOVE_ACTIVE", error: "Recording storage operation is active" }
        : { ok: true }),
    });
  });
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Recording" }).click();
    await page.getByRole("tab", { name: "Storage" }).click();
    const compress = page.getByRole("button", { name: "Compress now" });
    await expect(compress).toBeVisible();
    await compress.click();
    await expect(page.getByRole("alert")).toContainText("Recording storage operation is active");
    await expect(compress).toBeEnabled();
    await compress.click();
    await expect(page.getByText("Compression complete")).toBeVisible();
    expect(attempts).toBe(2);
  } finally {
    await page.unroute("**/api/storage/sessions");
    await page.unroute("**/api/storage/compress");
  }
});

test("storage and cache totals refresh while settings stay open", async ({ page }) => {
  await page.clock.install();
  let cacheRequests = 0;
  let storageRequests = 0;
  await page.route("**/api/cache/status", async (route) => {
    cacheRequests++;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ bytesUsed: cacheRequests * 1024, maxBytes: 1024 * 1024, entries: cacheRequests }),
    });
  });
  await page.route("**/api/storage/sessions", async (route) => {
    storageRequests++;
    const totalBytes = storageRequests * 1024;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        total: 1,
        binCount: 1,
        gzCount: 0,
        totalBytes,
        binBytes: totalBytes,
        gzBytes: 0,
        byGame: {},
        diskTotal: 0,
        diskFree: 0,
      }),
    });
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Recording" }).click();
  await expect(page.getByText("1.0 KB / 1.0 MB")).toBeVisible();
  await page.clock.fastForward(5_000);
  await expect(page.getByText("2.0 KB / 1.0 MB")).toBeVisible();

  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(page.getByText("1.0 KB", { exact: true }).first()).toBeVisible();
  await page.clock.fastForward(30_000);
  await expect(page.getByText("2.0 KB", { exact: true }).first()).toBeVisible();
});


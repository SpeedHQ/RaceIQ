import { expect, test } from "@playwright/test";

test("a driver connects RaceIQ Online, shares laps, sees a lap on the board and signs out", async ({ page, request }) => {
  const onlineState = async () => (await request.get("/api/online/state")).json();
  const initial = await onlineState();
  const connectResponse = await request.post("/api/online/connect", {
    data: { accountEpoch: initial.accountEpoch, expectedRevision: initial.revision },
  });
  expect(connectResponse.ok()).toBe(true);
  const connect = await connectResponse.json();
  await page.goto(connect.authorizationUrl, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "You're signed in.", exact: true })).toBeVisible();
  await expect.poll(async () => (await onlineState()).connection.status).toBe("connected");

  await page.goto("/settings/online", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Online E2E Driver", { exact: true })).toBeVisible();
  const share = page.getByRole("switch", { name: "Share my best AC EVO laps", exact: true });
  await expect(share).not.toBeChecked();
  await share.click();
  await expect(share).toBeChecked();
  await expect.poll(async () => (await onlineState()).preferences?.visibility).toBe("public");

  await page.getByRole("button", { name: "Edit name", exact: true }).click();
  await page.getByRole("textbox", { name: "Display name", exact: true }).fill("Renamed Driver");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Renamed Driver", { exact: true })).toBeVisible();

  const opened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Connect Twitch", exact: true }).click();
  const browser = await opened;
  await expect(browser.getByRole("heading", { name: "Your channel is connected.", exact: true })).toBeVisible();
  await browser.close();
  await expect(page.getByRole("link", { name: "E2E twitch channel", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect Twitch", exact: true })).toBeVisible();

  await page.goto("/ac-evo/leaderboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("listitem").and(page.locator("[aria-current=true]")).filter({ hasText: "Online E2E Driver" }).first()).toBeVisible();

  await page.goto("/settings/online", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect.poll(async () => (await onlineState()).connection.status).toBe("signed_out");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

import { expect, test } from "@playwright/test";

test("a driver connects RaceIQ Online, chooses what to share and signs out", async ({ page, request }) => {
  const initial = await (await request.get("/api/online/state")).json();
  const connectResponse = await request.post("/api/online/connect", {
    data: { accountEpoch: initial.accountEpoch, expectedRevision: initial.revision },
  });
  expect(connectResponse.ok()).toBe(true);
  const connect = await connectResponse.json();
  await request.post(`${new URL(connect.authorizationUrl).origin}/__test__/consent`, { data: { accepted: true } });
  await page.goto(connect.authorizationUrl, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "You're signed in.", exact: true })).toBeVisible();
  await expect.poll(async () => (await (await request.get("/api/online/state")).json()).connection.status).toBe("connected");
  const connectedState = await (await request.get("/api/online/state")).json();
  expect(connectedState.consent.status).toBe("accepted");

  await page.goto("/settings/online", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Online", exact: true })).toBeVisible();
  await expect(page.getByLabel("Leaderboard name", { exact: true })).toHaveValue(connectedState.connection.account.displayName);
  const publicPreference = page.getByRole("switch", { name: "Share my best AC EVO laps", exact: true });
  await expect(publicPreference).toBeEnabled();
  if (!(await publicPreference.isChecked())) await publicPreference.click();
  await expect(publicPreference).toBeChecked();
  const setupPreference = page.getByRole("switch", { name: "Share setup attachments", exact: true });
  if (!(await setupPreference.isChecked())) await setupPreference.click();
  await expect(setupPreference).toBeChecked();
  const name = page.getByLabel("Leaderboard name", { exact: true });
  if (await name.inputValue() !== "Integration Driver") await name.fill("Integration Driver");
  const save = page.getByRole("button", { name: "Save", exact: true });
  if (await save.isEnabled()) await save.click();
  await expect.poll(async () => {
    const state = await (await request.get("/api/online/state")).json();
    return [state.preferences.visibility, state.preferences.setupUploads, state.connection.account.displayName];
  }).toEqual(["public", true, "Integration Driver"]);

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect.poll(async () => (await (await request.get("/api/online/state")).json()).connection.status).toBe("signed_out");
  await expect(page.getByRole("button", { name: "Sign in with Discord", exact: true })).toBeVisible();
});

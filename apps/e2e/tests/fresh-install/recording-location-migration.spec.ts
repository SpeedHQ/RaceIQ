import { expect, test } from "@playwright/test";
import { runtime } from "@raceiq/e2e-support/config/runtime";

test.describe.configure({ retries: 0 });
test("an empty recording folder does not show a migration dialog", async ({ page, request }) => {
  const api = `http://localhost:${runtime.freshInstall.port}`;
  const access = await request.get(`${api}/api/auth/status`);
  expect(access.ok()).toBe(true);
  if ((await access.json() as { pending: boolean }).pending) {
    const setup = await request.post(`${api}/api/auth/setup`, { data: { password: null, exposureConfirmed: true } });
    expect(setup.ok()).toBe(true);
  }
  const status = await request.get(`${api}/api/storage/layout-migration`);
  expect(status.ok()).toBe(true);
  expect(await status.json()).toMatchObject({ fileCount: 0, progress: { status: "idle" } });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

import { expect, type Page } from "@playwright/test";

import { assertNoHorizontalOverflow } from "./responsive/assertions";

const ROUTE_ERROR_TEXT = [/desktop required/i, /\bnot found\b/i, /\broute error\b/i];

export async function gotoSeededRoute(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded", timeout: 60_000 });
}

export async function assertHealthySeededRoute(page: Page, trackHeading?: string): Promise<void> {
  const workspace = page.locator("[data-responsive-workspace]");
  await expect(workspace).toHaveCount(1, { timeout: 15_000 });
  await expect(workspace).toBeVisible();
  for (const text of ROUTE_ERROR_TEXT) {
    await expect(page.getByText(text)).toHaveCount(0);
  }
  await assertNoHorizontalOverflow(page);

  if (trackHeading) {
    await expect(page.getByText(trackHeading, { exact: false }).first()).toBeVisible({
      timeout: 15_000,
    });
  }
}

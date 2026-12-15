import type { Page } from "@playwright/test";

/** Replay lists dock page actions in the lap header's Actions menu; Spectate compare has the dock's own. */
export function actionsMenu(page: Page) {
  return page.locator("[data-dock-actions], [data-lap-actions]").first();
}

export type DockActionName = "Edit dock" | "New page" | "Duplicate page" | "Delete page" | "Rename page" | "Move page left" | "Move page right" | "Restore built-in pages";

export async function dockAction(page: Page, name: DockActionName) {
  await actionsMenu(page).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
}

export async function startEdit(page: Page) {
  await dockAction(page, "Edit dock");
  await page.locator("[data-dock-catalog]").waitFor({ state: "visible" });
}

export async function finishEdit(page: Page) {
  await page.locator("[data-dock-done]").click();
  await page.locator("[data-dock-catalog]").waitFor({ state: "detached" });
}

export async function discardEdit(page: Page) {
  await page.locator("[data-dock-cancel]").click();
  const confirm = page.locator("[data-dock-discard-confirm]");
  if (await confirm.isVisible()) await confirm.click();
  await page.locator("[data-dock-catalog]").waitFor({ state: "detached" });
}

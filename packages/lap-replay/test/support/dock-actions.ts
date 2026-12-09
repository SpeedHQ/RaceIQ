import type { Page } from "@playwright/test";

/** Replay lists dock page actions in the lap header's Actions menu; Spectate compare has the dock's own. */
export function actionsMenu(page: Page) {
  return page.locator("[data-dock-actions], [data-lap-actions]").first();
}

export async function dockAction(page: Page, name: "Edit dock" | "New page" | "Duplicate page" | "Delete page") {
  await actionsMenu(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** Opens edit mode from the Actions menu, or finishes it with Done. */
export async function toggleEdit(page: Page) {
  const done = page.locator("[data-dock-edit]");
  if (await done.isVisible()) await done.click();
  else await dockAction(page, "Edit dock");
}

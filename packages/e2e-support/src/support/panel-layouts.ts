import { expect, type APIRequestContext } from "@playwright/test";

export const EMPTY_PANEL_LAYOUT = { widths: {}, railWidth: null };

/** Desktop panel layouts live in server settings, shared by every spec on the seeded server. */
export async function resetPanelLayouts(request: APIRequestContext) {
  for (const key of ["replay-panel-width", "spectate-panel-width"]) {
    const response = await request.put(`/api/settings/panel-layouts/${key}`, { data: EMPTY_PANEL_LAYOUT });
    expect(response.ok()).toBe(true);
  }
}

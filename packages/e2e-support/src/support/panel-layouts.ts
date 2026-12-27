import { expect, type APIRequestContext } from "@playwright/test";

export const EMPTY_PANEL_LAYOUT = { widths: {}, railWidth: null };

/** Desktop panel layouts live in server settings, shared by every spec on the seeded server. */
export async function resetPanelLayouts(request: APIRequestContext) {
  for (const key of ["replay-panel-width", "spectate-panel-width"]) {
    const response = await request.put(`/api/settings/panel-layouts/${key}`, { data: EMPTY_PANEL_LAYOUT });
    expect(response.ok()).toBe(true);
  }
}

export async function savedPanelLayout(request: APIRequestContext, key: string): Promise<unknown> {
  const response = await request.get("/api/settings");
  expect(response.ok()).toBe(true);
  const settings: unknown = await response.json();
  if (!settings || typeof settings !== "object" || !("panelLayouts" in settings)) return undefined;
  const layouts = settings.panelLayouts;
  return layouts && typeof layouts === "object" && key in layouts ? Object.getOwnPropertyDescriptor(layouts, key)?.value : undefined;
}

export const KNOWN_PRESETS = ["classic", "basics", "current", "corners", "car", "braking", "traction", "hybrid", "racing-line"];

/** Opens the workspace on one dock page that holds exactly these panels. */
export async function seedDock(request: APIRequestContext, key: "replay-panel-width" | "spectate-panel-width", docked: readonly string[]) {
  const response = await request.put(`/api/settings/panel-layouts/${key}`, {
    data: { widths: {}, railWidth: null, docked, order: docked, knownPresets: KNOWN_PRESETS, pages: [], activePage: 0 },
  });
  expect(response.ok()).toBe(true);
}

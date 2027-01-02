import { mergeSavedSettings } from "@raceiq/client-platform/hooks/settings";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { DEFAULT_SCREEN_STANDINGS_SETTINGS, type ScreenCar, type ScreenStandingsEditStatus, type ScreenStandingsGame, type ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { defaultScreenStandingsRegion } from "@raceiq/shared/telemetry/live/screen-standings-layouts";
import type { Hono } from "hono";

export interface StandingsBoard { gameId: ScreenStandingsGame; enabled: boolean; playerPosition: number; cars: ScreenCar[] }

const OPEN_AFTER_MS = 1_000;
const SAVED_AFTER_MS = 4_000;

/** Answers like the backend while the desktop app reads `board`. */
export function addStandingsAnswers(api: Hono, board: StandingsBoard): Hono {
  const { gameId, enabled, playerPosition, cars } = board;
  let settings: DisplaySettings = { ...DEFAULT_DISPLAY_SETTINGS, screenStandings: { ...DEFAULT_SCREEN_STANDINGS_SETTINGS, [gameId]: { enabled, region: enabled ? defaultScreenStandingsRegion(gameId) : null } } };
  const status = (): ScreenStandingsStatus => {
    const saved = settings.screenStandings[gameId];
    if (!saved.enabled) return { state: "off", gameId, latest: null };
    if (!saved.region) return { state: "needs-region", gameId, latest: null };
    return { state: "reading", gameId, latest: { gameId, playerPosition, playerPenalty: null, playerPitStops: null, cars } };
  };
  let startedAt = 0;
  let isCancelled = false;
  const editStatus = (): ScreenStandingsEditStatus => {
    if (isCancelled) return { state: "cancelled" };
    const elapsed = Date.now() - startedAt;
    if (elapsed < OPEN_AFTER_MS) return { state: "waiting" };
    if (elapsed < SAVED_AFTER_MS) return { state: "open" };
    const { screenStandings } = settings;
    settings = { ...settings, screenStandings: { ...screenStandings, [gameId]: { ...screenStandings[gameId], region: defaultScreenStandingsRegion(gameId) } } };
    return { state: "saved" };
  };
  const base = "/api/live/screen-standings";
  api.get("/api/settings", (c) => c.json(settings));
  api.put("/api/settings", async (c) => c.json(settings = mergeSavedSettings(settings, await c.req.json())));
  api.get(`${base}/status`, (c) => c.json(status()));
  api.post(`${base}/edit`, (c) => {
    startedAt = Date.now();
    isCancelled = false;
    return c.json({ editId: crypto.randomUUID() });
  });
  api.get(`${base}/edit/:id`, (c) => c.json(editStatus()));
  api.delete(`${base}/edit/:id`, (c) => {
    isCancelled = true;
    return c.body(null, 204);
  });
  return api;
}

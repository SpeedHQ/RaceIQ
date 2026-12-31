import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { DEFAULT_SCREEN_STANDINGS_SETTINGS, type ScreenCar, type ScreenRow, type ScreenStandingsGame, type ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { defaultScreenStandingsRegion, SCREEN_STANDINGS_LAYOUTS } from "@raceiq/shared/telemetry/live/screen-standings-layouts";
import type { Hono } from "hono";

export interface StandingsBoard { gameId: ScreenStandingsGame; enabled: boolean; playerPosition: number; cars: ScreenCar[] }

const cell = (text: string) => ({ text, confidence: 0.99 });

function rowsOf({ cars, playerPosition }: StandingsBoard): ScreenRow[] {
  const row = { carNumber: null, gapColor: null, penalty: null, offLap: null, isPlayer: false };
  const player: ScreenRow = { ...row, position: cell(String(playerPosition)), name: cell("Test Player"), gap: null, isPlayer: true };
  const others = cars.map((car): ScreenRow => ({ ...row, position: cell(String(car.position)), name: cell(car.name ?? ""), gap: cell(String(car.gapS ?? "")), penalty: car.penalty?.kind === "time" ? cell(`+${car.penalty.seconds}s`) : null }));
  return [...others, player].sort((a, b) => Number(a.position!.text) - Number(b.position!.text));
}

function drawWindow(board: StandingsBoard): string {
  const { window, region, rows, columns } = SCREEN_STANDINGS_LAYOUTS[board.gameId];
  const text = (x: number, y: number, value: string | undefined, color = "white") => `<text x="${region.x + x}" y="${region.y + y + rows.height * 0.75}" fill="${color}" font-family="sans-serif" font-size="${rows.height * 0.65}">${value ?? ""}</text>`;
  const drawn = rowsOf(board).slice(0, rows.count).map((row, index) => {
    const y = rows.top + index * rows.step;
    return text(columns.position![0]!, y, row.position?.text) + text(columns.name![0]!, y, row.name?.text, row.isPlayer ? "skyblue" : "white") + text(columns.gap![0]!, y, row.gap?.text) + text(columns.penalty![0]!, y, row.penalty?.text, "tomato");
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${window.width}" height="${window.height}"><rect width="100%" height="100%" fill="slategray"/><rect x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}" fill="black"/>${drawn.join("")}</svg>`;
}

/** Answers like the backend while the desktop app reads `board`. */
export function addStandingsAnswers(api: Hono, board: StandingsBoard): Hono {
  const { gameId, enabled, playerPosition, cars } = board;
  let settings = { ...DEFAULT_DISPLAY_SETTINGS, screenStandings: { ...DEFAULT_SCREEN_STANDINGS_SETTINGS, [gameId]: { enabled, region: enabled ? defaultScreenStandingsRegion(gameId) : null } } };
  const status = (): ScreenStandingsStatus => {
    const saved = settings.screenStandings[gameId];
    if (!saved.enabled) return { state: "off", gameId, latest: null };
    if (!saved.region) return { state: "needs-region", gameId, latest: null };
    return { state: "reading", gameId, latest: { gameId, playerPosition, playerPenalty: null, cars } };
  };
  const base = "/api/live/screen-standings";
  api.get("/api/settings", (c) => c.json(settings));
  api.put("/api/settings", async (c) => c.json(settings = { ...settings, ...await c.req.json() }));
  api.get(`${base}/status`, (c) => c.json(status()));
  api.post(`${base}/snapshot`, (c) => c.json({ requestId: "board" }));
  api.get(`${base}/snapshot/:id`, (c) => c.body(drawWindow(board), 200, { "Content-Type": "image/svg+xml" }));
  api.post(`${base}/snapshot/:id/test`, (c) => c.json({ testId: "board" }));
  api.get(`${base}/tests/:id`, (c) => c.json({ version: 1, gameId, sequence: 0, capturedAgoMs: 0, rows: rowsOf(board) }));
  return api;
}

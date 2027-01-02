import { expect, test } from "@playwright/test";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import type { NormalizedRect, ScreenRow, ScreenStandingsGame, ScreenStandingsSettings } from "@raceiq/shared/telemetry/live/screen-standings";
import { defaultScreenStandingsRegion } from "@raceiq/shared/telemetry/live/screen-standings-layouts";
import { FakeShell } from "../../../support/screen-standings/fake-shell";
import { LiveRace } from "../../../support/screen-standings/live-race";

const text = (value: string | null | undefined) => value ? { text: value, confidence: 0.95 } : null;

function row(position: number, name: string, gap: string, extra: { carNumber?: string; gapColor?: "green" | "red"; penalty?: string; pitStops?: string; isPlayer?: boolean } = {}): ScreenRow {
  return {
    position: text(String(position)), name: text(name), gap: text(gap), carNumber: text(extra.carNumber), gapColor: extra.gapColor ?? null,
    penalty: text(extra.penalty), pitStops: text(extra.pitStops), offLap: null, inPit: null, isPlayer: extra.isPlayer ?? false,
  };
}

interface GameCase {
  gameId: ScreenStandingsGame;
  name: string;
  position: number;
  rows: ScreenRow[];
  /** Cells of each car, with its name second. */
  preview: string[][];
}

const GAMES: GameCase[] = [
  {
    gameId: "fm-2023", name: "Forza Motorsport 2023", position: 9,
    rows: [row(1, "Test Leader", "+12.4"), row(8, "Test Ahead", "+0.1", { pitStops: "1" }), row(9, "Test Player", "--", { isPlayer: true }), row(10, "Test Behind", "-0.2", { pitStops: "0" })],
    preview: [["8", "Test Ahead", "0.1 s ahead", "–", "1"], ["10", "Test Behind", "0.2 s behind", "–", "0"]],
  },
  {
    gameId: "ac-evo", name: "Assetto Corsa Evo", position: 4,
    rows: [
      row(12, "Test Lapped", "-16.6", { carNumber: "77", gapColor: "green", penalty: "+5.0s" }),
      row(3, "Test Ahead", "-0.3", { carNumber: "21", gapColor: "green" }),
      row(4, "Test Player", "+0.0", { carNumber: "46", isPlayer: true }),
      row(5, "Test Behind", "+10.1", { carNumber: "88", gapColor: "red" }),
    ],
    preview: [["12", "Test Lapped", "16.6 s ahead", "5.0 s"], ["3", "Test Ahead", "0.3 s ahead"], ["5", "Test Behind", "10.1 s behind"]],
  },
];

test("a driver places the board area on the game and sees the cars RaceIQ reads", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const server = await IsolatedServer.start(testInfo.outputPath("test-data-screen-standings"));
  let shell: FakeShell | null = null;
  let race: LiveRace | null = null;
  try {
    shell = await FakeShell.start(server.apiURL, { "fm-2023": GAMES[0].rows, "ac-evo": GAMES[1].rows });
    const desktop = shell;
    for (const { gameId, name, position, preview } of GAMES) {
      await test.step(name, async () => {
        race = new LiveRace(gameId, position, server.udpPort);
        await expect.poll(() => desktop.config?.gameId, { timeout: 30_000 }).toBe(gameId);
        const readsBefore = desktop.reads;
        desktop.hasGameWindow = false;
        const chosen = defaultScreenStandingsRegion(gameId);
        const smaller: NormalizedRect = { ...chosen, width: chosen.width * 0.9, height: chosen.height * 0.9 };
        const savedArea = async () => (await (await page.request.get(`${server.apiURL}/api/settings`)).json() as { screenStandings: ScreenStandingsSettings }).screenStandings[gameId];
        const adjusting = `Line up the box with the board in ${name}, then select Save in the game.`;
        await page.goto(`${server.baseURL}/settings/games`, { waitUntil: "domcontentloaded" });
        const openGame = () => page.getByRole("tab").and(page.getByTitle(name, { exact: true })).click({ timeout: 30_000 });
        const game = page.getByRole("tabpanel");
        await openGame();
        const toggle = game.getByRole("switch", { name: "Read the game screen (OCR)", exact: true });
        await expect(toggle).toBeEnabled({ timeout: 30_000 });
        await expect(toggle).not.toBeChecked();
        expect(desktop.config?.capture).toBe(false);
        expect(desktop.reads).toBe(readsBefore);

        await toggle.click();
        await expect(game.getByRole("alert")).toHaveText("RaceIQ can't find the game window. Start the game, or restore its window if it is minimized.", { timeout: 15_000 });
        await expect(page.getByRole("dialog")).toHaveCount(0);

        desktop.hasGameWindow = true;
        const editWindow = game.getByRole("button", { name: "Edit window", exact: true });
        await editWindow.click();
        await expect(game.getByText(adjusting, { exact: true })).toBeVisible({ timeout: 15_000 });
        await game.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect.poll(() => desktop.openEditId).toBeNull();
        expect(await savedArea()).toEqual({ enabled: true, region: null });

        await editWindow.click();
        await expect.poll(() => desktop.openEditId).not.toBeNull();
        await desktop.save(smaller);
        expect(await savedArea()).toEqual({ enabled: true, region: smaller });
        await expect.poll(() => desktop.config?.region).toEqual(smaller);

        const expectPreview = async () => {
          const cars = game.getByRole("table", { name: "Cars read from the board" });
          for (const cells of preview) {
            const car = cars.getByRole("row").filter({ has: page.getByRole("cell", { name: cells[1], exact: true }) });
            for (const cell of cells) await expect(car.getByRole("cell", { name: cell, exact: true })).toBeVisible({ timeout: 20_000 });
          }
        };
        await expectPreview();
        await page.reload({ waitUntil: "domcontentloaded" });
        await openGame();
        await expect(toggle).toBeChecked({ timeout: 30_000 });
        await expectPreview();

        await page.goto(`${server.baseURL}/live`, { waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: "OCR: Reading the board.", exact: true }).click({ timeout: 30_000 });
        const standings = page.getByRole("dialog", { name: "OCR", exact: true });
        await expect(standings.getByRole("switch", { name: "Read the game screen (OCR)", exact: true })).toBeChecked();
        await expect(standings.getByRole("table", { name: "Cars read from the board" })).toBeVisible();

        await standings.getByRole("button", { name: "Edit window", exact: true }).click();
        await expect(standings.getByText(adjusting, { exact: true })).toBeVisible({ timeout: 15_000 });
        await page.keyboard.press("Escape");
        await expect(standings).toBeHidden();
        await page.goto("about:blank");
        await desktop.save(chosen);
        expect(await savedArea()).toEqual({ enabled: true, region: chosen });
        await expect.poll(() => desktop.config?.region).toEqual(chosen);
        race.close();
        race = null;
      });
    }
  } finally {
    (race as LiveRace | null)?.close();
    try {
      await shell?.stop();
    } finally {
      await server.stop();
    }
  }
});

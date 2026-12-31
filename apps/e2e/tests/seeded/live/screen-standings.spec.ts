import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import type { ScreenRow, ScreenStandingsGame, ScreenStandingsSettings } from "@raceiq/shared/telemetry/live/screen-standings";
import { SCREEN_STANDINGS_LAYOUTS } from "@raceiq/shared/telemetry/live/screen-standings-layouts";
import { FakeShell, type GameWindow } from "../../../support/screen-standings/fake-shell";
import { LiveRace } from "../../../support/screen-standings/live-race";

const text = (value: string | null | undefined) => value ? { text: value, confidence: 0.95 } : null;

function row(position: number, name: string, gap: string, extra: { carNumber?: string; gapColor?: "green" | "red"; penalty?: string; isPlayer?: boolean } = {}): ScreenRow {
  return {
    position: text(String(position)), name: text(name), gap: text(gap), carNumber: text(extra.carNumber), gapColor: extra.gapColor ?? null,
    penalty: text(extra.penalty), offLap: null, isPlayer: extra.isPlayer ?? false,
  };
}

interface GameCase {
  gameId: ScreenStandingsGame;
  name: string;
  position: number;
  /** Screen pixels the box is dragged down, away from the nearest edge. */
  moveY: number;
  rows: ScreenRow[];
  /** Cells of each car, with its name second. */
  preview: string[][];
}

const GAMES: GameCase[] = [
  {
    gameId: "fm-2023", name: "Forza Motorsport 2023", position: 9, moveY: 30,
    rows: [row(1, "Test Leader", "+12.4"), row(8, "Test Ahead", "+0.1"), row(9, "Test Player", "--", { isPlayer: true }), row(10, "Test Behind", "-0.2")],
    preview: [["8", "Test Ahead", "0.1 s ahead"], ["10", "Test Behind", "0.2 s behind"]],
  },
  {
    gameId: "ac-evo", name: "Assetto Corsa Evo", position: 4, moveY: -30,
    rows: [
      row(12, "Test Lapped", "-16.6", { carNumber: "77", gapColor: "green", penalty: "+5.0s" }),
      row(3, "Test Ahead", "-0.3", { carNumber: "21", gapColor: "green" }),
      row(4, "Test Player", "+0.0", { carNumber: "46", isPlayer: true }),
      row(5, "Test Behind", "+10.1", { carNumber: "88", gapColor: "red" }),
    ],
    preview: [["12", "Test Lapped", "16.6 s ahead", "5.0 s"], ["3", "Test Ahead", "0.3 s ahead"], ["5", "Test Behind", "10.1 s behind"]],
  },
];

/** A plain game window with a panel where the game shows its board. */
async function drawWindow(browser: Browser, gameId: ScreenStandingsGame): Promise<Buffer> {
  const { window, region } = SCREEN_STANDINGS_LAYOUTS[gameId];
  const page = await browser.newPage({ viewport: window, deviceScaleFactor: 1 });
  await page.setContent(`<body style="margin:0;background:#456"><div style="position:absolute;background:#111;left:${region.x}px;top:${region.y}px;width:${region.width}px;height:${region.height}px"></div></body>`);
  const png = await page.screenshot({ type: "png" });
  await page.close();
  return png;
}

async function dragBy(page: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
}

async function pixels(field: Locator): Promise<number> {
  return Number(await field.inputValue());
}

test("a driver chooses the board area and sees the cars RaceIQ reads", async ({ browser, page }, testInfo) => {
  test.setTimeout(180_000);
  const windows: Record<ScreenStandingsGame, GameWindow> = {
    "fm-2023": { png: await drawWindow(browser, "fm-2023"), rows: GAMES[0].rows },
    "ac-evo": { png: await drawWindow(browser, "ac-evo"), rows: GAMES[1].rows },
  };
  const server = await IsolatedServer.start(testInfo.outputPath("test-data-screen-standings"));
  let shell: FakeShell | null = null;
  let race: LiveRace | null = null;
  try {
    shell = await FakeShell.start(server.apiURL, windows);
    const desktop = shell;
    for (const { gameId, name, position, moveY, rows, preview } of GAMES) {
      await test.step(name, async () => {
        race = new LiveRace(gameId, position, server.udpPort);
        await expect.poll(() => desktop.config?.gameId, { timeout: 30_000 }).toBe(gameId);
        const readsBefore = desktop.reads;
        await page.goto(`${server.baseURL}/settings/games`, { waitUntil: "domcontentloaded" });
        const game = page.getByRole("region", { name, exact: true });
        const toggle = game.getByRole("switch", { name: "Read standings from the screen", exact: true });
        await expect(toggle).toBeEnabled({ timeout: 30_000 });
        await expect(toggle).not.toBeChecked();
        expect(desktop.config?.capture).toBe(false);
        expect(desktop.reads).toBe(readsBefore);

        await toggle.click();
        const dialog = page.getByRole("dialog", { name: `Choose board area: ${name}` });
        const box = dialog.getByRole("group", { name: "Board area", exact: true });
        await expect(box).toBeVisible({ timeout: 15_000 });
        const left = dialog.getByLabel("Left (px)");
        const top = dialog.getByLabel("Top (px)");
        const width = dialog.getByLabel("Width (px)");
        const start = SCREEN_STANDINGS_LAYOUTS[gameId].region;
        await expect(left).toHaveValue(String(start.x));
        await expect(width).toHaveValue(String(start.width));

        await box.scrollIntoViewIfNeeded();
        const drawn = (await box.boundingBox())!;
        await dragBy(page, { x: drawn.x + drawn.width / 2, y: drawn.y + drawn.height / 2 }, 60, moveY);
        await expect.poll(() => pixels(left)).toBeGreaterThan(start.x);
        const movedTop = await pixels(top);
        expect(Math.sign(movedTop - start.y)).toBe(Math.sign(moveY));
        await expect(width).toHaveValue(String(start.width));

        await box.scrollIntoViewIfNeeded();
        const moved = (await box.boundingBox())!;
        await dragBy(page, { x: moved.x + moved.width + 6, y: moved.y + moved.height + 6 }, -40, -20);
        await expect.poll(() => pixels(width)).toBeLessThan(start.width);

        const beforeKeys = { left: await pixels(left), width: await pixels(width) };
        await box.press("ArrowRight");
        await expect(left).toHaveValue(String(beforeKeys.left + 1));
        await box.press("Shift+ArrowRight");
        await expect(width).toHaveValue(String(beforeKeys.width + 1));

        await dialog.getByRole("button", { name: "Test", exact: true }).click();
        const found = dialog.getByRole("table", { name: "Rows found in the snapshot" });
        await expect(found.getByRole("row")).toHaveCount(rows.length + 1, { timeout: 15_000 });
        await expect(found.getByRole("cell", { name: "Test Ahead", exact: true })).toBeVisible();
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await expect(dialog).toBeHidden();

        const saved = await (await page.request.get(`${server.apiURL}/api/settings`)).json() as { screenStandings: ScreenStandingsSettings };
        const tested = desktop.tested.at(-1)!;
        expect(tested.gameId).toBe(gameId);
        expect(saved.screenStandings[gameId]).toEqual({ enabled: true, region: tested.region });

        const expectPreview = async () => {
          const cars = game.getByRole("table", { name: "Cars read from the board" });
          for (const cells of preview) {
            const car = cars.getByRole("row").filter({ has: page.getByRole("cell", { name: cells[1], exact: true }) });
            for (const cell of cells) await expect(car.getByRole("cell", { name: cell, exact: true })).toBeVisible({ timeout: 20_000 });
          }
        };
        await expectPreview();
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(toggle).toBeChecked({ timeout: 30_000 });
        await expectPreview();

        await page.goto(`${server.baseURL}/live`, { waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: "Standings: Reading the board.", exact: true }).click({ timeout: 30_000 });
        const standings = page.getByRole("dialog", { name: "Standings", exact: true });
        await expect(standings.getByRole("switch", { name: "Read standings from the screen", exact: true })).toBeChecked();
        await expect(standings.getByRole("table", { name: "Cars read from the board" })).toBeVisible();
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

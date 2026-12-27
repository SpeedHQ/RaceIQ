import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

import { carSlugFromPresetId } from "@raceiq/game-ac-evo/carsetup";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "../../../test-fixtures/artifacts/carsetup", name));
const original = fixture("F1 default.carsetup");
const changed = fixture("F1 default 2.carsetup");
const otherCar = fixture("mustang.carsetup");

interface SetupFiles {
  expectedDir: string;
  cars: { model: string; name: string; carId: string }[];
  trackOptions: { trackId: string; folder: string; name: string }[];
}

let files: SetupFiles;
let car: SetupFiles["cars"][number];
let indy: SetupFiles["trackOptions"][number];
let trackDir: string;
let createdIds: number[] = [];

async function endOpenRun(request: APIRequestContext) {
  const { run } = (await (await request.get("/api/experiments/run")).json()) as { run: { id: number } | null };
  if (run) await request.post(`/api/experiments/runs/${run.id}/end`);
}

test.beforeEach(async ({ request }) => {
  files = (await (await request.get("/api/tunes/setup-files?gameId=ac-evo")).json()) as SetupFiles;
  car = files.cars.find((item) => item.model === carSlugFromPresetId(parseCarSetup(original)!.presetId))!;
  indy = files.trackOptions.find((item) => item.trackId === JSON.stringify(["Brands Hatch", "Indy"]))!;
  trackDir = join(files.expectedDir, car.name.trim(), indy.folder);
  rmSync(join(files.expectedDir, car.name.trim()), { recursive: true, force: true });
  await endOpenRun(request);
});

test.afterEach(async ({ request }) => {
  await endOpenRun(request);
  for (const id of createdIds) await request.delete(`/api/experiments/${id}`);
  createdIds = [];
  rmSync(join(files.expectedDir, car.name.trim()), { recursive: true, force: true });
});

async function choose(page: Page, label: string, option: string) {
  const input = page.getByRole("combobox", { name: label });
  await input.click();
  await input.fill(option);
  await page.getByRole("option", { name: option }).first().click();
}

async function openNewExperiment(page: Page) {
  await page.goto("/ac-evo/experiments", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "+ New experiment" }).click();
  const dialog = page.getByRole("dialog", { name: "New experiment" });
  await expect(dialog.getByRole("button", { name: "Create experiment" })).toBeDisabled();
  await expect(dialog.getByText("Choose a car and a track")).toBeVisible();
  await choose(page, "Car", car.name.trim());
  await choose(page, "Track and layout", indy.name);
  return dialog;
}

async function createWithoutSetup(page: Page) {
  const dialog = await openNewExperiment(page);
  await dialog.getByRole("radio", { name: /Add later/ }).check();
  await dialog.getByRole("button", { name: "Create experiment" }).click();
  await expect(page.getByRole("heading", { name: "Add your base setup" })).toBeVisible();
  createdIds.push(Number(new URL(page.url()).pathname.split("/").at(-1)));
}

async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("E1, E2, E5, E9: no setup, then a saved file becomes v1, a run survives leaving, and an overwritten file is restored", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await createWithoutSetup(page);
  await expect(page.getByText(trackDir.slice(files.expectedDir.length + 1).split(/[\\/]/)[0]!).first()).toBeVisible();
  await expect(page.getByText("Waiting for a saved setup…")).toBeVisible();

  mkdirSync(trackDir, { recursive: true });
  const saved = join(trackDir, "Quali.carsetup");
  writeFileSync(saved, original.subarray(0, 40));
  await page.waitForTimeout(3_000);
  await expect(page.getByRole("button", { name: "Use as base" })).toHaveCount(0);
  writeFileSync(saved, original);
  await expect(page.getByText("Quali.carsetup")).toBeVisible({ timeout: 10_000 });

  const elsewhere = join(files.expectedDir, car.name.trim(), "Monza");
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(elsewhere, "Low drag.carsetup"), changed);
  await expect(page.getByRole("button", { name: "Copy to this track" })).toBeVisible({ timeout: 10_000 });

  await page.getByRole("listitem").filter({ hasText: "Quali.carsetup" }).last().getByRole("button", { name: "Use as base" }).click();
  const start = page.getByRole("button", { name: "Start run" });
  await expect(start).toBeFocused();
  await expect(page.getByText("Testing v1: Quali.carsetup")).toBeVisible();
  await start.press("Enter");
  await expect(page.getByRole("heading", { name: "Load v1 in the garage: Quali.carsetup" })).toBeVisible();
  await page.getByRole("button", { name: "I've loaded it" }).click();
  await expect(page.getByRole("heading", { name: /0 of 3 clean laps/ })).toBeVisible();

  const workspace = page.url();
  await page.goto("/ac-evo/setups", { waitUntil: "domcontentloaded" });
  await page.goto("/ac-evo/experiments", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/0 of 3 clean laps/).first()).toBeVisible();
  await expect(page.getByRole("cell", { name: "Quali.carsetup" })).toBeVisible();
  await page.goto(workspace, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: /0 of 3 clean laps/ })).toBeVisible();

  await page.getByRole("button", { name: "End run" }).click();
  await page.getByRole("button", { name: "Start another run" }).click();
  await start.click();
  await expect(page.getByRole("heading", { name: "Load v1 in the garage: Quali.carsetup" })).toBeVisible();
  writeFileSync(saved, changed);
  await expect(page.getByText("Quali.carsetup changed since v1 was saved.")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Restore original" }).click();
  await expect.poll(() => readdirSync(trackDir).length).toBe(2);
  const restored = readdirSync(trackDir).find((name) => name !== "Quali.carsetup")!;
  expect(readFileSync(join(trackDir, restored)).equals(original)).toBe(true);
  expect(readFileSync(saved).equals(changed)).toBe(true);
  await expect(page.getByRole("status").filter({ hasText: restored })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save as new version" })).toBeVisible();
  await expect(page.getByRole("heading", { name: `Load v1 in the garage: ${restored}` })).toBeVisible();

  await page.getByRole("button", { name: "End run" }).click();
  await expect(page.getByRole("heading", { name: "Clean laps recorded: 0" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start another run" })).toBeVisible();
  expect(errors.errors).toEqual([]);
});

test("E3, E4: library setups and dropped files either work or say why not", async ({ page, request }) => {
  const tune = await request.post("/api/tunes", { data: { name: "Typed by hand", author: "Me", carId: car.carId, category: "circuit", description: "", settings: {}, gameId: "ac-evo" } });
  expect(tune.ok(), await tune.text()).toBe(true);
  const { id: tuneId } = (await tune.json()) as { id: number };
  try {
    const dialog = await openNewExperiment(page);
    await dialog.getByRole("radio", { name: /RaceIQ library/ }).check();
    await choose(page, "RaceIQ library", "Typed by hand");
    await expect(dialog.getByRole("button", { name: "Create experiment" })).toBeDisabled();

    const input = dialog.locator('input[type="file"]');
    await input.setInputFiles({ name: "broken.carsetup", mimeType: "application/octet-stream", buffer: Buffer.from("not a setup") });
    await expect(dialog.getByRole("alert")).toBeVisible();
    await input.setInputFiles({ name: "acc.json", mimeType: "application/json", buffer: Buffer.from("{}") });
    await expect(dialog.getByRole("alert")).toBeVisible();
    await input.setInputFiles({ name: "mustang.carsetup", mimeType: "application/octet-stream", buffer: otherCar });
    await expect(dialog.getByRole("alert")).toContainText("not this experiment's car");
    await input.setInputFiles({ name: "race.carsetup", mimeType: "application/octet-stream", buffer: original });
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(dialog.getByText("race.carsetup")).toBeVisible();
    await choose(page, "Car", files.cars.find((item) => item.model !== car.model)!.name.trim());
    await expect(dialog.getByText("race.carsetup")).toHaveCount(0);
    await expect(dialog.getByRole("radio", { name: /Setup file/ })).not.toBeChecked();
    await choose(page, "Car", car.name.trim());
    await input.setInputFiles({ name: "race.carsetup", mimeType: "application/octet-stream", buffer: original });
    await expect(dialog.getByText("race.carsetup")).toBeVisible();
    await dialog.getByRole("button", { name: "Create experiment" }).click();
    await expect(page.getByRole("button", { name: "Start run" })).toBeVisible();
    createdIds.push(Number(new URL(page.url()).pathname.split("/").at(-1)));
    expect(readdirSync(trackDir).map((name) => basename(name))).toEqual(["race.carsetup"]);
  } finally {
    await request.delete(`/api/tunes/${tuneId}`);
  }
});

test("E13: the start flow works at 360 px with visible reasons and no sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await createWithoutSetup(page);
  await expectNoSidewaysScroll(page);
  await page.getByRole("button", { name: "Drive without a base" }).click();
  await expect(page.getByRole("button", { name: "End run" })).toBeVisible();
  await expect(page.getByText("No setup yet. Your laps stay unassigned until you add a base.").first()).toBeVisible();
  await expectNoSidewaysScroll(page);
});

for (const game of [{ id: "acc", route: "acc" }, { id: "f1-2025", route: "f125" }]) {
  test(`E12: a ${game.id} experiment runs and only one run is open at a time`, async ({ page, request }) => {
    const first = await request.post("/api/experiments", { data: { gameId: game.id, name: `Run ${game.id}`, carId: "1", trackId: "1", focus: "driver" } });
    expect(first.status(), await first.text()).toBe(201);
    const id = ((await first.json()) as { id: number }).id;
    createdIds.push(id);
    await page.goto(`/${game.route}/experiments/${id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Start run" }).click();
    await expect(page.getByRole("button", { name: "End run" })).toBeVisible();

    const second = await request.post("/api/experiments", { data: { gameId: "ac-evo", name: "Blocked", carId: car.carId, trackId: indy.trackId, focus: "driver" } });
    const blocked = ((await second.json()) as { id: number }).id;
    createdIds.push(blocked);
    await page.goto(`/ac-evo/experiments/${blocked}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(`Run ${game.id} already has a run open. End it before you start this one.`)).toBeVisible();
    await page.getByRole("button", { name: `Open Run ${game.id}` }).click();
    await page.getByRole("button", { name: "End run" }).click();
    await expect(page.getByRole("button", { name: "Start another run" })).toBeVisible();
  });
}

test("E14: the overlay widget confirms the setup, asks before ending and reports a failed action", async ({ page, request }) => {
  mkdirSync(trackDir, { recursive: true });
  const setupPath = join(trackDir, "Race.carsetup");
  writeFileSync(setupPath, original);
  const created = await request.post("/api/experiments", { data: { gameId: "ac-evo", name: "Overlay", carId: car.carId, trackId: indy.trackId, baseSetupPath: setupPath, focus: "car" } });
  expect(created.status(), await created.text()).toBe(201);
  const id = ((await created.json()) as { id: number }).id;
  createdIds.push(id);
  expect((await request.post(`/api/experiments/${id}/runs`, { data: {} })).status()).toBe(201);
  const state = async () => ((await (await request.get("/api/experiments/run")).json()) as { run: { state: string } | null }).run?.state ?? null;

  const monitors = [{ id: "m1", primary: true, x: 0, y: 0, width: 1280, height: 720 }];
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { state: "running", editing: false, monitors, hideHotkey: "Alt+1", hideHotkeyRegistered: true } }));
  await page.route("**/api/overlays/displayed-layout", (route) => route.fulfill({
    json: { gameId: "ac-evo", selection: "e2e-experiment", layout: { version: 1, unit: "metric", placements: [{ id: "run", widget: "experiment", enabled: true, monitor: null, x: 40, y: 40, width: 420, height: 210, opacity: 1 }] } },
  }));
  await page.goto(`/overlay?monitors=${encodeURIComponent(JSON.stringify(monitors))}`, { waitUntil: "domcontentloaded" });
  const widget = page.getByRole("region", { name: "Experiment" });

  await page.route("**/api/experiments/runs/**", (route) => route.abort());
  await widget.getByRole("button", { name: "I've loaded it" }).click();
  await expect(widget.getByRole("alert")).toBeVisible();
  expect(await state()).toBe("waiting-setup");
  await page.unroute("**/api/experiments/runs/**");

  await widget.getByRole("button", { name: "I've loaded it" }).click();
  await expect.poll(state).toBe("recording");
  await widget.getByRole("button", { name: "End run" }).click();
  await widget.getByRole("button", { name: "Keep going" }).click();
  expect(await state()).toBe("recording");
  await widget.getByRole("button", { name: "End run" }).click();
  await widget.getByRole("button", { name: "End run" }).click();
  await expect.poll(state).toBeNull();
});

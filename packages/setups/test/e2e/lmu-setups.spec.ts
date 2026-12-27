import { randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { lmuCarCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

const fixture = join(import.meta.dirname, "../../../game-lmu-metadata/test/fixtures/SECTORFLOW_DRY_LMP3DKR_FUJ_0904_V2_Q.svm");
const settingsDir = join(runtime.seeded.dataDir, "setup-home", "LMU", "UserData", "player", "Settings");
const FUEL = "Fuel Ratio";

let name: string;
let baseline: string;

test.beforeEach(() => {
  name = `e2e-${randomUUID()}`;
  baseline = `${name}.svm`;
  mkdirSync(settingsDir, { recursive: true });
  copyFileSync(fixture, join(settingsDir, baseline));
});

test.afterEach(() => {
  for (const file of readdirSync(settingsDir)) if (file.startsWith(name)) rmSync(join(settingsDir, file), { recursive: true, force: true });
});

const listed = (page: Page, fileName: string) => page.getByRole("checkbox", { name: fileName, exact: true });
const editor = (page: Page) => page.getByTestId("setup-editor");
const fuel = (page: Page) => page.getByRole("spinbutton", { name: FUEL, exact: true });
const raiseFuel = (page: Page) => page.getByRole("button", { name: `Raise ${FUEL}`, exact: true }).click();
const fuelLine = (path: string) => /^FuelSetting=(\d+)/m.exec(readFileSync(path, "latin1"))?.[1];

async function openEditor(page: Page, path: string) {
  await page.goto(`/lmu/setups/edit?path=${encodeURIComponent(path)}`, { waitUntil: "domcontentloaded" });
  await expect(editor(page)).toContainText(path.split("/").at(-1)!);
}

async function openSaveDialog(page: Page): Promise<Locator> {
  await editor(page).getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save or download edited setup" });
  await expect(dialog.getByRole("button", { name: "Save new game-folder file" })).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  return dialog;
}

async function saveAs(dialog: Locator, fileName: string) {
  await dialog.getByLabel("New setup filename").fill(fileName);
  await dialog.getByRole("button", { name: "Save new game-folder file" }).click();
}

test("E1, E2: imports and saves reach other tabs, also after a lost connection, and a taken name adds nothing", async ({ page, context }) => {
  const observer = await context.newPage();
  let disconnect: (() => void) | undefined;
  let holdReconnect: Promise<void> | undefined;
  await observer.routeWebSocket(/\/ws(?:\?|$)/, async (socket) => {
    if (holdReconnect) await holdReconnect;
    const server = socket.connectToServer();
    disconnect = () => {
      void server.close();
      void socket.close();
    };
  });
  await observer.goto("/lmu/setups", { waitUntil: "domcontentloaded" });
  await expect(listed(observer, baseline)).toBeVisible();
  await expect.poll(() => Boolean(disconnect)).toBe(true);

  const imported = `${name}-imported.svm`;
  await page.goto("/lmu/setups", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const importDialog = page.getByRole("dialog", { name: "Import Setup" });
  await importDialog.getByLabel("Upload .svm").setInputFiles(fixture);
  await expect(importDialog.getByText(/Ginetta/)).toBeVisible();
  await importDialog.getByRole("combobox", { name: "Existing track folder" }).click();
  await page.getByRole("option", { name: "Settings root" }).click();
  await importDialog.getByLabel("New setup filename").fill(baseline);
  await importDialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(importDialog.getByRole("alert")).toContainText("already exists");
  await importDialog.getByLabel("New setup filename").fill(imported);
  await importDialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(editor(page)).toContainText(imported);
  expect(readFileSync(join(settingsDir, imported)).equals(readFileSync(fixture))).toBe(true);
  await expect(listed(observer, imported)).toBeVisible();
  await expect(listed(observer, baseline)).toHaveCount(1);

  const reconnect = Promise.withResolvers<void>();
  holdReconnect = reconnect.promise;
  disconnect!();
  const missed = `${name}-missed.svm`;
  await raiseFuel(page);
  const saveDialog = await openSaveDialog(page);
  await saveAs(saveDialog, imported);
  await expect(saveDialog.getByRole("alert")).toContainText("already exists");
  await saveAs(saveDialog, missed);
  await expect(editor(page)).toContainText(missed);
  await expect(listed(observer, missed)).toHaveCount(0);
  reconnect.resolve();
  await expect(listed(observer, missed)).toBeVisible({ timeout: 15_000 });
  await expect(listed(observer, imported)).toHaveCount(1);
});

test("E3: a row and a direct link open the file, and a bad path shows an error without an old setup", async ({ page }) => {
  const other = `${name}-other.svm`;
  copyFileSync(fixture, join(settingsDir, other));
  const release = Promise.withResolvers<void>();
  await page.route((url) => url.pathname === "/api/lmu/setup-content" && url.searchParams.get("path") === baseline, async (route) => {
    await release.promise;
    await route.continue();
  });

  await page.goto("/lmu/setups", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: baseline }).click();
  await expect(page).toHaveURL(/\/lmu\/setups\/edit\?path=/);
  await page.goBack();
  await page.getByRole("button", { name: other }).click();
  await expect(editor(page)).toContainText(other);
  const late = page.waitForResponse((response) => response.url().includes("/api/lmu/setup-content") && response.url().includes(baseline));
  release.resolve();
  await late;
  await expect(editor(page)).toContainText(other);

  await openEditor(page, baseline);
  await expect(fuel(page)).toHaveValue("95");

  await page.goto(`/lmu/setups/edit?path=${name}-missing.svm`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert")).toContainText("not found");
  await expect(editor(page)).toHaveCount(0);
  await page.goto("/lmu/setups/edit?path=..%2F..%2Fsecret.svm", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  await page.goto("/lmu/setups/edit", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Setups", exact: true }).click();
  await expect(listed(page, baseline)).toBeVisible();
});

test("E4: pending edits survive updates, reset, download and save as a new file, and leaving asks first", async ({ page, context }) => {
  await openEditor(page, baseline);
  await raiseFuel(page);
  await expect(fuel(page)).toHaveValue("96");

  // Another tab saves a file, which refreshes this tab's list of setups.
  const writer = await context.newPage();
  const fromWriter = `${name}-writer.svm`;
  await openEditor(writer, baseline);
  await raiseFuel(writer);
  await saveAs(await openSaveDialog(writer), fromWriter);
  await expect(editor(writer)).toContainText(fromWriter);
  await writer.close();
  await page.getByRole("button", { name: new RegExp(baseline.replaceAll(".", "\\.")) }).click();
  await expect(page.getByRole("menuitem", { name: fromWriter })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(fuel(page)).toHaveValue("96");

  await page.getByRole("button", { name: "Reset edits" }).click();
  await expect(fuel(page)).toHaveValue("95");
  await expect(editor(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled();

  await raiseFuel(page);
  await editor(page).getByRole("button", { name: "Cancel", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "Discard pending edits?" });
  await leave.getByRole("button", { name: "Keep editing" }).click();
  await expect(fuel(page)).toHaveValue("96");

  let dialog = await openSaveDialog(page);
  await dialog.getByLabel("New setup filename").fill(`${name}-download.svm`);
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download new SVM" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(`${name}-download.svm`);
  expect(fuelLine(await download.path())).toBe("96");

  const edited = `${name}-edited.svm`;
  dialog = await openSaveDialog(page);
  await saveAs(dialog, edited);
  await expect(editor(page)).toContainText(edited);
  await expect(page).toHaveURL(new RegExp(`path=${name}-edited\\.svm`));
  await expect(fuel(page)).toHaveValue("96");
  expect(fuelLine(join(settingsDir, edited))).toBe("96");
  expect(readFileSync(join(settingsDir, baseline)).equals(readFileSync(fixture))).toBe(true);

  await raiseFuel(page);
  await editor(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await leave.getByRole("button", { name: "Discard edits" }).click();
  await expect(listed(page, edited)).toBeVisible();
});

test("E4: a source changed on disk is refused with the edits kept, and without the game folder only download is left", async ({ page }) => {
  await openEditor(page, baseline);
  await raiseFuel(page);
  appendFileSync(join(settingsDir, baseline), "\r\n");
  const dialog = await openSaveDialog(page);
  await saveAs(dialog, `${name}-stale.svm`);
  await expect(dialog.getByRole("alert")).toContainText("Source setup changed");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(fuel(page)).toHaveValue("96");
  expect(readdirSync(settingsDir)).not.toContain(`${name}-stale.svm`);

  await page.route((url) => url.pathname === "/api/lmu/setups", (route) => route.fulfill({ json: { baseDir: null, tracks: [], files: [], error: "LMU Settings folder not found" } }));
  await openEditorAfterDiscard(page, baseline);
  await raiseFuel(page);
  const withoutFolder = await openSaveDialog(page);
  await expect(withoutFolder.getByRole("button", { name: "Save new game-folder file" })).toBeDisabled();
  await expect(withoutFolder.getByRole("button", { name: "Download new SVM" })).toBeEnabled();
});

/** A full page load with pending edits raises the browser's own leave prompt. */
async function openEditorAfterDiscard(page: Page, path: string) {
  let asked = "";
  page.once("dialog", (prompt) => {
    asked = prompt.type();
    void prompt.accept();
  });
  await openEditor(page, path);
  expect(asked).toBe("beforeunload");
}

test("E5: LMU setups open around the 3D car, light up parts, and leave unavailable settings alone", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await openEditor(page, baseline);
  const stage = page.getByTestId("setup-car-stage");
  await expect(stage).toBeVisible();
  await page.getByRole("spinbutton", { name: "Tyre pressure, front left", exact: true }).hover();
  await expect(stage).toHaveAttribute("data-parts", "wheelFL");
  const wing = page.getByRole("spinbutton", { name: "Wing, rear", exact: true });
  await wing.hover();
  await expect(stage).toHaveAttribute("data-parts", "rearWing");

  await expect(wing).toHaveAccessibleDescription("8.5 deg");
  await page.getByRole("button", { name: "Raise Wing, rear", exact: true }).click();
  await expect(wing).toHaveAccessibleDescription("8 (+1)");
  await wing.fill("-1");
  await wing.fill("8.5");
  await wing.blur();
  await expect(wing).toHaveValue("8");
  await wing.press("End");
  await wing.press("Backspace");
  await expect(wing).toHaveValue("");
  await wing.press("5");
  await expect(wing).toHaveValue("5");
  await wing.press("Backspace");
  await wing.blur();
  await expect(wing).toHaveValue("5");

  await expect(page.getByRole("button", { name: "Lower Rear brake duct blanking", exact: true })).toBeDisabled();
  await page.getByText("Fixed by the car").click();
  await expect(page.getByText("Fuel carried is derived")).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: /Fuel Carried/ })).toHaveCount(0);
  expect(browserErrors.errors).toEqual([]);
});

test("E3, E5: two setups compare by setting, and an explanation opens in the guide", async ({ page }) => {
  await openEditor(page, baseline);
  await page.getByRole("button", { name: "Raise Wing, rear", exact: true }).click();
  await page.getByRole("button", { name: "Raise Tyre pressure, front left", exact: true }).click();
  const other = `${name}-compare.svm`;
  await saveAs(await openSaveDialog(page), other);
  await expect(editor(page)).toContainText(other);
  await expect(page.getByRole("spinbutton", { name: "Wing, rear", exact: true })).toHaveAccessibleDescription("8 (+1)");

  await page.goto("/lmu/setups", { waitUntil: "domcontentloaded" });
  await listed(page, baseline).check();
  await listed(page, other).check();
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  const comparison = page.getByRole("dialog", { name: "Compare" });
  await expect(comparison.getByRole("row", { name: /REARWING\.RWSetting/ })).toContainText("8.5 deg");
  await expect(comparison.getByRole("row", { name: /REARWING\.RWSetting/ })).toContainText("8 (+1)");
  await expect(comparison.getByRole("row")).toHaveCount(3);
  await comparison.getByRole("row", { name: /FRONTLEFT\.PressureSetting/ }).getByRole("button", { name: "Parameter explanation" }).click();
  await expect(page).toHaveURL(/\/lmu\/setups\/guides\?parameter=pressure/);
  await expect(page.getByRole("heading", { name: "Guide", exact: true })).toBeVisible();
});

test("an LMU experiment starts from a saved setup and shows it read-only", async ({ page, request }) => {
  const { files } = (await (await request.get("/api/lmu/setups")).json()) as { files: { path: string; carId: string }[] };
  const car = lmuCarCatalog.find((item) => item.id === files.find((file) => file.path === baseline)!.carId)!;
  const pick = async (label: string, option: string) => {
    const input = page.getByRole("dialog").getByRole("combobox", { name: label });
    await input.click();
    await input.fill(option);
    await page.getByRole("option", { name: option }).first().click();
  };
  const folder = join(settingsDir, `${name}-track`);
  mkdirSync(folder);
  copyFileSync(fixture, join(folder, baseline));

  await page.goto("/lmu/experiments", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "+ New experiment" }).click();
  const dialog = page.getByRole("dialog", { name: "New experiment" });
  await expect(dialog.getByText("Choose a car and a track")).toBeVisible();
  await pick("Car", car.name);
  await pick("Track", `${name}-track`);
  await expect(dialog.getByRole("button", { name: "Create experiment" })).toBeDisabled();
  await pick("Base setup", baseline);
  await dialog.getByRole("button", { name: "Create experiment" }).click();
  await expect(page).toHaveURL(/\/lmu\/experiments\/\d+$/);
  const experimentId = new URL(page.url()).pathname.split("/").at(-1);
  try {
    await page.getByTitle("View this version's setup file contents").first().click();
    const contents = page.getByRole("dialog", { name: baseline });
    await expect(contents.getByRole("region", { name: "Suspension" })).toContainText("Spring rate, front left");
    await expect(contents.getByRole("spinbutton")).toHaveCount(0);
  } finally {
    await request.delete(`/api/experiments/${experimentId}`);
  }
});

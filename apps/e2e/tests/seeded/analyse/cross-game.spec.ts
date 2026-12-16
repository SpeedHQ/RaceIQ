import { expect, test } from "@playwright/test";

import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import { exerciseCrossGameControls } from "./controls";
import { openAnalyseLap } from "./fixtures";

for (const game of SEEDED_GAME_CASES) {
  test(`Analyse shared controls work for ${game.gameId} recordings`, async ({ page, request }) => {
    const target = await getSeededLapMeta(request, game.gameId);
    const browserErrors = collectBrowserErrors(page);
    await openAnalyseLap(page, target, game.prefix);
    await exerciseCrossGameControls(page, game.gameId === "f1-2025" && Boolean(target.carSetup), target.lapNumber);
    expect(browserErrors.errors, "unexpected browser errors in seeded Analyse").toEqual([]);
  });
}

test("Session MoTeC import locks current game selection", async ({ page }) => {
  test.setTimeout(60_000);
  await page.route("**/api/laps/detect-import", async (route) => {
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ format: "motec", supported: true, gameIds: [], captureCount: 1, message: null }) });
  });
  await page.goto("/acc/sessions");
  await page.getByRole("button", { name: /import/i }).click();
  const sessionDialog = page.getByRole("dialog");
  await sessionDialog.locator('input[type="file"]').setInputFiles({ name: "sample.ld", mimeType: "application/octet-stream", buffer: Buffer.from("synthetic") });
  const motecDialog = page.getByRole("dialog");
  await expect(motecDialog).toContainText("Import MoTeC log");

  await expect(motecDialog).toContainText("Assetto Corsa Competizione");
  await expect(motecDialog).not.toContainText("Game Assetto Corsa Competizione");
  await expect(motecDialog.getByRole("combobox", { name: "Game" })).toHaveCount(0);
  await motecDialog.getByPlaceholder("Search cars...").click();
  await page.getByRole("option", { name: "Ferrari 296 GT3 2023", exact: true }).click();
  await expect(motecDialog.getByPlaceholder("Search cars...")).toHaveValue("Ferrari 296 GT3 2023");
  await expect(motecDialog.getByPlaceholder("Search setups...")).toBeVisible();
  await motecDialog.getByPlaceholder("Search tracks...").click();
  await expect(page.getByRole("option", { name: "Brands Hatch (GP)" })).toBeVisible();
});

test("F1 MoTeC import searches team cars and tracks without a setup picker", async ({ page }) => {
  await page.route("**/api/laps/detect-import", async (route) => {
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ format: "motec", supported: true, gameIds: [], captureCount: 1, message: null }) });
  });
  await page.goto("/f125/sessions");
  await page.getByRole("button", { name: /import/i }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles({ name: "sample.ld", mimeType: "application/octet-stream", buffer: Buffer.from("synthetic") });
  await expect(dialog).toContainText("Import MoTeC log");
  const cars = dialog.getByPlaceholder("Search cars...");
  await cars.click();
  await expect(page.getByRole("option", { name: "Ferrari", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "Mercedes", exact: true })).toBeVisible();
  await cars.fill("F1 World");
  await page.getByRole("option", { name: "F1 World", exact: true }).click();
  await expect(cars).toHaveValue("F1 World");
  const tracks = dialog.getByPlaceholder("Search tracks...");
  await tracks.fill("Silverstone");
  await page.getByRole("option", { name: "Silverstone Circuit (Grand Prix)", exact: true }).click();
  await expect(tracks).toHaveValue("Silverstone Circuit (Grand Prix)");
  await expect(dialog.getByPlaceholder("Search setups...")).toHaveCount(0);
  await expect(dialog.getByPlaceholder("Pick a car first")).toHaveCount(0);
  await expect(dialog.getByText("Setup (optional)", { exact: true })).toHaveCount(0);
  await expect(dialog).toContainText("MoTeC import is not supported for F1 2025 yet.");
  await dialog.locator('input[accept=".ldx"]').setInputFiles({ name: "sample.ldx", mimeType: "application/octet-stream", buffer: Buffer.from("<LDX />") });
  await expect(dialog.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
});

test("Replay shows line similarity only with a track racing line", async ({ page, request }) => {
  for (const [gameId, prefix, withoutLine] of [["fm-2023", "fm23", false], ["ac-evo", "ac-evo", false], ["fm-2023", "fm23", true]] as const) {
    const target = await getSeededLapMeta(request, gameId);
    const response = await request.get(`/api/track-boundaries/${encodeURIComponent(target.trackId)}?gameId=${gameId}`);
    expect(response.ok()).toBe(true);
    const boundaries = await response.json() as { raceLine?: unknown[] } | null;
    // Every seeded track has a game or generated racing line; drop it to cover the empty state.
    expect(boundaries?.raceLine?.length ?? 0, `${gameId} racing line`).toBeGreaterThan(1);
    await page.unrouteAll();
    if (withoutLine) await page.route("**/api/track-boundaries/**", async (route) => {
      const served = await route.fetch();
      await route.fulfill({ response: served, json: { ...(await served.json()), raceLine: null } });
    });
    await openAnalyseLap(page, target, prefix);
    const scene = page.locator("[data-replay-scene]");
    const canvas = scene.locator("canvas[data-renderer-backend]");
    await expect(canvas).toHaveAttribute("data-track-racing-line-dots", withoutLine ? "0" : /^[1-9]\d*$/);
    const widget = scene.getByRole("region", { name: "Line similarity · Racing line" });
    if (!withoutLine) {
      await expect(widget).toBeVisible();
      const seek = page.getByRole("slider", { name: "Replay position" });
      const box = (await seek.boundingBox())!;
      await seek.click({ position: { x: box.width / 2, y: box.height / 2 } });
      await expect(widget).toContainText(/\d+%/);
      await expect(widget).toContainText(/Mean spread: \d+\.\d{2} m/);
    } else {
      await expect(scene).toHaveAttribute("data-scene-ready", "true");
      await expect(widget).toHaveCount(0);
    }
  }
});

test("Replay cycles tire trail modes and remembers full-lap trails", async ({ page, request }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("spectate-focus-mode", "ers"));
  await openAnalyseLap(page, await getSeededLapMeta(request, "fm-2023"), "fm23");
  const scene = page.locator("[data-replay-scene]");
  const canvas = scene.locator("canvas[data-renderer-backend]");
  const trails = scene.locator("[data-tire-trail-mode]");
  await expect(canvas).toHaveAttribute("data-scene-rendered", "true");
  const focus = page.getByRole("toolbar", { name: "Focus mode", exact: true });
  await expect(focus.getByRole("button", { name: "ERS mode", exact: true })).toHaveCount(0);
  await expect(focus.getByRole("button", { name: "Inputs", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(trails).toHaveCount(1);
  await expect(trails).toHaveAccessibleName("Tire trails · Off");
  await expect(canvas).toHaveAttribute("data-a-full-trail-count", "0");
  await trails.click();
  await expect(trails).toHaveAccessibleName("Tire trails");
  await expect(canvas).toHaveAttribute("data-a-full-trail-count", "0");
  await trails.press("Enter");
  await expect(trails).toHaveAccessibleName("Full-lap tire trails");
  await expect.poll(async () => Number(await canvas.getAttribute("data-a-full-trail-count"))).toBeGreaterThan(256);
  const fullCount = (await canvas.getAttribute("data-a-full-trail-count"))!;
  const seek = page.getByRole("slider", { name: "Replay position" });
  const box = (await seek.boundingBox())!;
  await seek.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect.poll(async () => Number(await canvas.getAttribute("data-render-time"))).toBeGreaterThan(1);
  await expect(canvas).toHaveAttribute("data-a-full-trail-count", fullCount);
  await expect(canvas).toHaveAttribute("data-a-trail-count", "0");
  await scene.screenshot({ path: testInfo.outputPath("replay-full-lap-tire-trails.png") });
  await page.reload();
  await expect(trails).toHaveAccessibleName("Full-lap tire trails");
  await expect(canvas).toHaveAttribute("data-a-full-trail-count", fullCount);
  await trails.click();
  await expect(trails).toHaveAccessibleName("Tire trails · Off");
  await expect(canvas).toHaveAttribute("data-a-full-trail-count", "0");
  await page.evaluate(() => {
    localStorage.removeItem("spectate-tire-trail-mode");
    localStorage.setItem("spectate-tire-trails", "true");
  });
  await page.reload();
  await expect(trails).toHaveAccessibleName("Tire trails");
  await expect(canvas).toHaveAttribute("data-a-full-trail-count", "0");
});

for (const [gameId, prefix] of [["acc", "acc"], ["ac-evo", "ac-evo"], ["fm-2023", "fm23"]] as const) {
  test(`Replay model modes preserve wheels and racing-line overlays follow seeded availability for ${gameId}`, async ({ page, request }, testInfo) => {
    const browserErrors = collectBrowserErrors(page);
    const nativeSceneRequests: string[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/replay/evo-scene/") && !path.endsWith("/car.glb")) nativeSceneRequests.push(path);
    });
    const target = await getSeededLapMeta(request, gameId);
    const response = await request.get(`/api/track-boundaries/${encodeURIComponent(target.trackId)}?gameId=${gameId}`);
    expect(response.ok()).toBe(true);
    const boundaries = await response.json() as { raceLine?: unknown[] } | null;
    const hasRacingLine = Array.isArray(boundaries?.raceLine) && boundaries.raceLine.length > 1;
    await openAnalyseLap(page, target, prefix);
    const scene = page.locator("[data-replay-scene]");
    await expect(scene).toHaveAttribute("data-scene-ready", "true");
    await expect(page.getByRole("region", { name: "Circuit overview", exact: true })).toBeVisible();
    const toggle = page.locator("[data-racing-line-mode]");
    const canvas = scene.locator("canvas[data-renderer-backend]");
    if (gameId === "ac-evo") {
      await expect(scene.locator("[data-replay-scenery-toggle]")).toHaveAttribute("aria-checked", "false");
      await expect(canvas).toHaveAttribute("data-evo-scene-visible", "false");
    }
    for (let step = 0; step < 32 && await canvas.getAttribute("data-native-view-visible") !== "true"; step++) {
      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.48);
      await page.mouse.wheel(0, -360);
      await page.evaluate(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        return promise;
      });
    }
    await expect(canvas).toHaveAttribute("data-native-view-visible", "true");
    const modelToggle = scene.locator("[data-spectate-car-model-toggle]");
    await expect(modelToggle).toHaveCount(1);
    for (const mode of ["hidden", "wire", "solid"]) {
      await modelToggle.click();
      await expect(canvas).toHaveAttribute("data-car-model-mode", mode);
      await expect(canvas).toHaveAttribute("data-a-car-visible", String(mode !== "hidden"));
      await expect(canvas).toHaveAttribute("data-a-wheel-visible-count", "4");
      await expect(canvas).toHaveAttribute("data-a-chassis-visible", String(mode !== "solid"));
      if (gameId === "fm-2023") await page.screenshot({ path: testInfo.outputPath(`replay-native-${mode}-chassis.png`), animations: "disabled" });
    }
    if (gameId === "fm-2023") await page.screenshot({ path: testInfo.outputPath("replay-native-car-and-wheels.png"), animations: "disabled" });
    const tireInfo = scene.getByRole("switch", { name: "Tire Info", exact: true });
    await tireInfo.hover();
    await expect(page.getByRole("tooltip", { name: "Tire Info", exact: true })).toBeVisible();
    await tireInfo.click();
    await expect(tireInfo).toHaveAttribute("aria-checked", "true");
    await expect(canvas).toHaveAttribute("data-a-tire-info-visible-count", "4");
    if (gameId === "fm-2023") await page.screenshot({ path: testInfo.outputPath("replay-native-tire-info.png"), animations: "disabled" });
    await tireInfo.press("Enter");
    await expect(tireInfo).toHaveAttribute("aria-checked", "false");
    await expect(canvas).toHaveAttribute("data-a-tire-info-visible-count", "0");
    if (hasRacingLine) {
      for (let step = 0; step < 4 && await toggle.getAttribute("data-racing-line-mode") !== "track"; step++) await toggle.click();
      await expect.poll(async () => Number(await canvas.getAttribute("data-track-racing-line-dots"))).toBeGreaterThan(0);
      await expect(canvas).toHaveAttribute("data-track-racing-line-visible", "true");
      for (let step = 0; step < 4 && await toggle.getAttribute("data-racing-line-mode") !== "off"; step++) await toggle.click();
      await expect(canvas).toHaveAttribute("data-track-racing-line-visible", "false");
      await toggle.click();
    } else {
      await expect(canvas).toHaveAttribute("data-track-racing-line-visible", "false");
    }
    expect(nativeSceneRequests).toEqual([]);
    expect(browserErrors.errors).toEqual([]);
  });
}

for (const [gameId, prefix] of [["ac-evo", "ac-evo"], ["f1-2025", "f125"]] as const) {
  test(`Replay remembers the scenery switch and keeps the recorded replay without ${gameId} installed`, async ({ page, request }) => {
    const scene = page.locator("[data-replay-scene]");
    const toggle = scene.locator("[data-replay-scenery-toggle]");
    const target = await getSeededLapMeta(request, gameId);
    await openAnalyseLap(page, target, prefix);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    const venueRequest = page.waitForRequest(sent => {
      const url = new URL(sent.url());
      return url.pathname.endsWith("/venue") && url.searchParams.get("trackId") === target.trackId;
    });
    await toggle.click();
    await venueRequest;
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("[data-evo-scene-status]")).toContainText("Showing standard replay");
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  });
}

test("F1 scene venue API rejects foreign origins and reports a missing install", async ({ request, baseURL }) => {
  const target = await getSeededLapMeta(request, "f1-2025");
  const origin = new URL(baseURL!);
  origin.hostname = "127.0.0.1";
  const venueUrl = new URL(`/api/replay/f1-scene/venue?trackId=${target.trackId}`, origin).href;
  const foreign = await request.get(venueUrl, { headers: { Origin: "http://untrusted.invalid" } });
  expect(foreign.status()).toBe(403);

  expect((await request.get(venueUrl)).status()).toBe(503);
});

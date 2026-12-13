import { expect, test } from "@playwright/test";

import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { getSeededLapMeta, getSeededLapTarget } from "@raceiq/e2e-support/support/seeded/laps";
import { exerciseCrossGameControls } from "./controls";
import { openAnalyseLap } from "./fixtures";

test("Analyse shared controls work across seeded game recordings", async ({ browser, baseURL, viewport, request }) => {
  test.setTimeout(70_000);

  const targets = await Promise.all(SEEDED_GAME_CASES.map((game) => getSeededLapMeta(request, game.gameId)));
  const errors: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < SEEDED_GAME_CASES.length) {
      const index = next++;
      const game = SEEDED_GAME_CASES[index]!;
      const target = targets[index]!;
      // One context per page: replay panels persist open state in localStorage, so a
      // shared context lets one game's panel toggle flip the other's mid-assertion.
      const isolated = await browser.newContext({ baseURL, viewport });
      try {
        const page = await isolated.newPage();
        const browserErrors = collectBrowserErrors(page);
        await openAnalyseLap(page, target, game.prefix);
        await exerciseCrossGameControls(page, game.gameId === "f1-2025" && Boolean(target.carSetup), target.lapNumber);
        errors.push(...browserErrors.errors);
      } finally {
        await isolated.close();
      }
    }
  };
  await Promise.all([worker(), worker()]);

  expect(errors.flat(), "unexpected browser errors in seeded Analyse matrix").toEqual([]);
});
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
    const target = await getSeededLapTarget(request, gameId);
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
  await openAnalyseLap(page, await getSeededLapTarget(request, "fm-2023"), "fm23");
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

test("Replay model modes preserve wheels and racing-line overlays follow seeded availability", async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const browserErrors = collectBrowserErrors(page);
  const nativeSceneRequests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/replay/evo-scene/") && !path.endsWith("/car.glb")) nativeSceneRequests.push(path);
  });
  const games = [["acc", "acc"], ["ac-evo", "ac-evo"], ["fm-2023", "fm23"]] as const;
  const lookups = await Promise.all(games.map(async ([gameId]) => {
    const target = await getSeededLapMeta(request, gameId);
    const response = await request.get(`/api/track-boundaries/${encodeURIComponent(target.trackId)}?gameId=${gameId}`);
    expect(response.ok()).toBe(true);
    return { target, boundaries: await response.json() as { raceLine?: unknown[] } | null };
  }));
  for (const [index, [gameId, prefix]] of games.entries()) {
    const { target, boundaries } = lookups[index]!;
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
  }
  expect(nativeSceneRequests).toEqual([]);
  expect(browserErrors.errors).toEqual([]);
});

test("Replay remembers the scenery switch wherever available", async ({ page, request }) => {
  test.setTimeout(90_000);
  const scene = page.locator("[data-replay-scene]");
  const toggle = scene.locator("[data-replay-scenery-toggle]");
  let tested = 0;
  const targets = await Promise.all(SEEDED_GAME_CASES.map((game) => getSeededLapMeta(request, game.gameId)));
  for (const [index, game] of SEEDED_GAME_CASES.entries()) {
    await openAnalyseLap(page, targets[index]!, game.prefix);
    await expect(scene).toBeVisible();
    if (!(await toggle.count())) continue;
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    tested++;
  }
  expect(tested, "at least one seeded replay must offer scenery").toBeGreaterThan(0);
});

type SceneBounds = [minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number];
type SceneVenue = { resourceBase: string; roadBounds: SceneBounds; cells: string[]; cellBounds: Record<string, SceneBounds> };

test("F1 scene venue API rejects foreign origins and serves bounded, well-formed scenery", async ({ request, baseURL }) => {
  const target = await getSeededLapMeta(request, "f1-2025");
  const origin = new URL(baseURL!);
  origin.hostname = "127.0.0.1";
  const venueUrl = new URL(`/api/replay/f1-scene/venue?trackId=${target.trackId}`, origin).href;
  const foreign = await request.get(venueUrl, { headers: { Origin: "http://untrusted.invalid" } });
  expect(foreign.status()).toBe(403);

  const response = await request.get(venueUrl);
  if (response.status() !== 200 && !process.env.F1_25_DIR) {
    expect([403, 503]).toContain(response.status());
    return;
  }
  expect(response.status()).toBe(200);
  const { resourceBase, roadBounds, cells, cellBounds } = await response.json() as SceneVenue;
  const [minX, , minZ, maxX, , maxZ] = roadBounds;
  const sceneryCells = cells.filter(id => id !== "base").sort();
  expect(sceneryCells.length, "installed circuit retains local scenery").toBeGreaterThan(0);
  expect(Object.keys(cellBounds).sort()).toEqual(sceneryCells);
  // Four 32 m corridor rings plus one grid cell for the road edge's position within the grid.
  const maxOverhang = 160;
  const farField = sceneryCells.filter(id => {
    const [left, , near, right, , far] = cellBounds[id]!;
    return left < minX - maxOverhang || right > maxX + maxOverhang ||
      near < minZ - maxOverhang || far > maxZ + maxOverhang;
  });
  expect(farField.map(id => [id, cellBounds[id]]), "scenery bounds beyond the circuit envelope in X/Z").toEqual([]);

  // Inspect the always-resident driving surface, not an arbitrary textured building.
  const resource = async (suffix: string) => {
    const res = await request.get(new URL(`${resourceBase}/${suffix}`, origin).href);
    expect(res.status()).toBe(200);
    return res.body();
  };
  const header = (bytes: Buffer) => JSON.parse(bytes.toString("utf8", 4, 4 + bytes.readUInt32LE(0)));
  const base = await resource("cell/base");
  const materialIds = new Set<number>();
  for (let p = 0; p < base.length;) {
    const { groups } = header(await resource(`mesh/${base.readUInt32LE(p)}`));
    for (const group of groups) materialIds.add(group.material);
    p += 8 + base.readUInt32LE(p + 4) * 64;
  }
  let maps = 0;
  let asphalt = false, paintedKerb = false;
  for (const id of materialIds) {
    const bytes = await resource(`material/${id}`);
    const { color } = header(bytes);
    if (!color) continue;
    const [offset, length] = color.bytes;
    expect(length).toBe(4 * color.width * color.height);
    const pixels = 4 + Math.ceil(bytes.readUInt32LE(0) / 4) * 4 + offset;
    expect(bytes.length).toBeGreaterThanOrEqual(pixels + length);
    if (target.trackId === "19") {
      let samples = 0, dark = 0, red = 0, white = 0;
      const step = 4 * Math.max(1, Math.floor(length / (4 * 4096)));
      for (let i = pixels; i < pixels + length; i += step) {
        const r = bytes[i]!, g = bytes[i + 1]!, b = bytes[i + 2]!;
        if (Math.max(r, g, b) < 125 && Math.max(r, g, b) - Math.min(r, g, b) < 35) dark++;
        if (r > 50 && r > 1.7 * g && r > 1.7 * b) red++;
        if (Math.min(r, g, b) > 125 && Math.max(r, g, b) - Math.min(r, g, b) < 35) white++;
        samples++;
      }
      asphalt ||= dark > samples / 2;
      paintedKerb ||= red > samples / 20 && white > samples / 20;
    }
    if (color.width > 1 && color.height > 1) maps++;
  }
  // Mexico has distinct asphalt and apex rumble textures.
  expect(maps).toBeGreaterThanOrEqual(target.trackId === "19" ? 2 : 1);
  if (target.trackId === "19") {
    expect(asphalt, "Base cell carries Mexico's dark asphalt").toBe(true);
    expect(paintedKerb, "Base cell carries Mexico's red and white kerb paint").toBe(true);
  }
});

// Whole-layout residency in overview is covered deterministically by packages/scene-3d/test/venue-stream.test.ts.
test("F1 replay renders installed circuit scenery in a worker or keeps the recorded replay when unavailable", async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(60_000);
  const target = await getSeededLapMeta(request, "f1-2025");
  const url = new URL(`/f125/sessions/${target.sessionId}/replay/${target.id}?forceWebGL=true`, baseURL);
  url.hostname = "127.0.0.1";
  await page.goto(url.href);
  const toggle = page.getByRole("switch", { name: "F1 25 track scene" });
  const canvas = page.locator("[data-replay-scene] canvas[data-renderer-backend]");
  await expect(page.locator("[data-replay-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const venue = page.waitForResponse(response => new URL(response.url()).pathname === "/api/replay/f1-scene/venue");
  await toggle.click();
  const response = await venue;
  expect(new URL(response.url()).searchParams.get("trackId")).toBe(target.trackId);
  if (response.status() === 200 || process.env.F1_25_DIR) {
    expect(response.status()).toBe(200);
    await expect(canvas).toHaveAttribute("data-evo-scene-visible", "true", { timeout: 45_000 });
    await expect(canvas).toHaveAttribute("data-evo-scene-triangles", /^[1-9]\d*$/);
    await expect.poll(
      async () => (await canvas.getAttribute("data-evo-scene-resident-cells") ?? "").split(" ").filter(Boolean).length,
      { message: "scenery cells stream in beyond the base cell", timeout: 45_000 },
    ).toBeGreaterThan(1);
    const workers = page.workers();
    const names = await Promise.all(workers.map(worker => worker.evaluate(() => self.name)));
    const renderer = workers[names.indexOf("raceiq-replay-renderer")];
    expect(renderer, "installed circuit uses the replay renderer worker").toBeDefined();
    expect(await canvas.evaluate(element => {
      try { (element as HTMLCanvasElement).getContext("2d"); }
      catch (error) { return error instanceof DOMException && error.name === "InvalidStateError"; }
      return false;
    }), "the page canvas has transferred rendering control").toBe(true);
    expect(await renderer!.evaluate(() => performance.getEntriesByType("resource")
      .some(entry => entry.name.includes("/api/replay/f1-scene/resources/")))).toBe(true);
    // Load timings are performance data: attach them rather than gate on this machine's speed.
    const timings = await page.evaluate(() => ["first-road-frame", "scenery-ready"].map(stage => {
      const [entry] = performance.getEntriesByName(`RaceIQ scene: ${stage}`, "measure") as PerformanceMeasure[];
      return { stage, durationMs: entry?.duration, ...entry?.detail };
    }));
    await testInfo.attach("scene-load-timings", { body: JSON.stringify(timings), contentType: "application/json" });
    await page.screenshot({ path: testInfo.outputPath("f1-installed-circuit.png") });
  } else {
    expect([403, 503]).toContain(response.status());
    await expect(page.locator("[data-evo-scene-status]")).toContainText("Showing standard replay");
  }
  await toggle.click();
  await expect(canvas).toHaveAttribute("data-evo-scene-visible", "false");
  await expect(page.locator("[data-replay-scene]")).toHaveAttribute("data-scene-ready", "true");
});

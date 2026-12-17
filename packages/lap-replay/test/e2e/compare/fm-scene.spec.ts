import { expect, test, type Page } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import type { SeededLapPair } from "@raceiq/e2e-support/compare/helpers";

const installedCar = "/api/replay/fm-scene/car.glb";
const venuePath = "/api/replay/fm-scene/venue";
const fakeFmSceneBase = "/api/replay/fm-scene/resources/00000000-0000-4000-8000-000000000000";

function scenePacket(header: object, ...arrays: (Float32Array | Uint32Array)[]) {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const offset = 4 + Math.ceil(json.length / 4) * 4;
  const data = new Uint8Array(offset + arrays.reduce((size, array) => size + array.byteLength, 0));
  new DataView(data.buffer).setUint32(0, json.length, true);
  data.set(json, 4);
  let cursor = offset;
  for (const array of arrays) {
    data.set(new Uint8Array(array.buffer), cursor);
    cursor += array.byteLength;
  }
  return Buffer.from(data.buffer);
}

/** Serves a minimal FM venue so scene state can reach `ready` without the installed game; `venue` gates the manifest response. */
async function fakeFmScenery(page: Page, venue?: Promise<void>) {
  const triangle = scenePacket(
    { positions: [0, 9], indices: [36, 3], groups: [{ material: 0, start: 0, count: 3 }] },
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), new Uint32Array([0, 1, 2]),
  );
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const base = Buffer.alloc(144);
  for (const mesh of [0, 1]) {
    base.writeUInt32LE(mesh, mesh * 72);
    base.writeUInt32LE(1, mesh * 72 + 4);
    identity.forEach((value, i) => base.writeFloatLE(value, mesh * 72 + 8 + i * 4));
  }
  await page.route("**/api/replay/fm-scene/venue?*", async route => {
    await venue;
    await route.fulfill({
      json: { cellSize: 100, cells: ["base"], roadBounds: [-1, -1, -1, 1, 1, 1], placements: 2, meshCount: 2, resourceBase: fakeFmSceneBase },
    });
  });
  await page.route(`**${fakeFmSceneBase}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${fakeFmSceneBase}/cell/base`) return route.fulfill({ contentType: "application/octet-stream", body: base });
    if (path === `${fakeFmSceneBase}/material/0`) return route.fulfill({ contentType: "application/octet-stream", body: scenePacket({ doubleSide: true }) });
    if (/\/mesh\/[01]$/.test(path)) return route.fulfill({ contentType: "application/octet-stream", body: triangle });
    return route.fulfill({ status: 404, json: { error: "FM scene generation not found" } });
  });
}

async function spectateUrl(baseURL: string | undefined, pair: SeededLapPair) {
  const dashboard = new URL(baseURL!);
  dashboard.hostname = "127.0.0.1";
  return new URL(`/fm23/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`, dashboard).href;
}

test("FM scenery requests the installed car and falls back to the catalog car on 404", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const pair = await getDistinctPair(request, "fm-2023");
  await page.addInitScript(() => localStorage.setItem("spectate-scenery", "true"));
  const venueGate = Promise.withResolvers<void>();
  await fakeFmScenery(page, venueGate.promise);
  await page.route(`**${installedCar}*`, route => route.fulfill({ status: 404, json: { error: "Forza Motorsport car not installed" } }));
  const venueRequests: string[] = [];
  const carRequests: string[] = [];
  page.on("request", sent => {
    const url = new URL(sent.url());
    if (url.pathname === venuePath) venueRequests.push(sent.url());
    if (url.pathname === installedCar) carRequests.push(sent.url());
  });

  await page.goto(await spectateUrl(baseURL, pair), { waitUntil: "domcontentloaded" });
  const scene = page.locator("[data-spectate-scene]");
  await expect(page.locator("[data-evo-scene-status]")).toContainText("Loading Forza Motorsport track scene", { timeout: 30_000 });
  venueGate.resolve();
  await expect(scene).toHaveAttribute("data-evo-scene-state", "ready", { timeout: 60_000 });
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });

  const canvas = page.locator("canvas[data-a-model-path]");
  for (const side of ["a", "b"]) {
    await expect(canvas).not.toHaveAttribute(`data-${side}-model-path`, /^\/api\/replay\/fm-scene\/car\.glb/);
    await expect(canvas).toHaveAttribute(`data-${side}-wheel-count`, "4");
  }
  expect(venueRequests.some(url => new URL(url).searchParams.get("trackId") === pair.lapA.trackId), "venue uses lap trackId").toBe(true);
  expect(carRequests.length, "installed car is requested before falling back").toBeGreaterThan(0);
  for (const url of carRequests) {
    expect(new URL(url).searchParams.get("carId"), "car.glb uses lap carId").toBe(pair.lapA.carId);
  }
});

test("FM venue 503 falls back to the standard replay without an error", async ({ page, request, baseURL }) => {
  test.setTimeout(60_000);
  const pair = await getDistinctPair(request, "fm-2023");
  await page.addInitScript(() => localStorage.setItem("spectate-scenery", "true"));
  await page.route("**/api/replay/fm-scene/venue?*", route => route.fulfill({ status: 503, json: { error: "Forza Motorsport install unavailable" } }));

  await page.goto(await spectateUrl(baseURL, pair));
  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  await expect(scene).toHaveAttribute("data-evo-scene-state", "unavailable");
  await expect(scene).toHaveAttribute("data-scene-error", "");
  await expect(page.locator("[data-evo-scene-status]")).toContainText("Forza Motorsport installation or scene reader unavailable. Showing standard replay.");
  await expect(page.locator("[data-spectate-scene] [role=\"alert\"]")).toHaveCount(0);
  await expect(page.locator("canvas[data-evo-scene-visible=true]")).toHaveCount(0);
  await expect(scene.locator("canvas[data-renderer-backend]")).toBeVisible();
});

test("FM real installed scene streams venue and car", async ({ page, request, baseURL }, testInfo) => {
  testInfo.skip(!process.env.FM_2023_DIR, "FM_2023_DIR not set");
  test.setTimeout(120_000);
  const pair = await getDistinctPair(request, "fm-2023");
  await page.addInitScript(() => localStorage.setItem("spectate-scenery", "true"));
  const carRequests: string[] = [];
  page.on("request", sent => {
    if (new URL(sent.url()).pathname === installedCar) carRequests.push(sent.url());
  });
  const venueResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === venuePath && url.searchParams.get("trackId") === pair.lapA.trackId;
  });
  const carResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === installedCar && url.searchParams.get("carId") === pair.lapA.carId;
  });

  await page.goto(await spectateUrl(baseURL, pair));
  expect((await venueResponse).status(), "FM venue response").toBe(200);
  expect((await carResponse).status(), "FM car response").toBe(200);
  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-evo-scene-state", "ready", { timeout: 90_000 });
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  const canvas = page.locator("canvas[data-a-model-path]");
  for (const side of ["a", "b"]) {
    await expect(canvas).toHaveAttribute(`data-${side}-model-path`, new RegExp(`^${installedCar}\\?carId=${pair.lapA.carId}$`));
    await expect(canvas).toHaveAttribute(`data-${side}-wheel-count`, "4");
  }
  expect(carRequests.some(url => new URL(url).searchParams.get("carId") === pair.lapA.carId)).toBe(true);
});

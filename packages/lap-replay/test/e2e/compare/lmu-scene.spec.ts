import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import { collisionFixture, masFixture, quad, writeLmuLayout, type FixtureSurface } from "../../support/lmu-install";

const venuePath = "/api/replay/lmu-scene/venue";
const REACH = 4000;
const strip = (material: string, x: number, width: number, y: number): FixtureSurface =>
  ({ material, triangles: quad([x, y, -REACH], [x, y, REACH], [x + width, y, REACH], [x + width, y, -REACH]) });
const surfaces = (y: number): FixtureSurface[] => [
  strip("ROADA_WET", -REACH, 2 * REACH, y),
  strip("RMBLFLAT_WET", 0, 20, y + 0.05),
  strip("GRASSA", 20, 200, y + 0.05),
  strip("GRAVELA", 220, 200, y + 0.05),
  { material: "ARMCOA", triangles: quad([420, y, -REACH], [420, y, REACH], [420, y + 40, REACH], [420, y + 40, -REACH]) },
];

let root: string;
/** Installed scenes answer only to the dashboard on this PC. */
let local: string;

async function selectFolder(request: APIRequestContext, directory: string | null) {
  const response = await request.put(`${local}/api/replay/game-installs/lmu`, { data: { directory }, headers: { Origin: local } });
  expect(response.status(), await response.text()).toBe(200);
}

function installFolder(name: string): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "Le Mans Ultimate.exe"), "marker");
  return folder;
}

const replayPath = (lap: { id: number; sessionId: number }) => `${local}/lmu/sessions/${lap.sessionId}/replay/${lap.id}?forceWebGL=true`;

test.describe.configure({ mode: "serial" });
test.beforeEach(async ({ page, baseURL }) => {
  const dashboard = new URL(baseURL!);
  dashboard.hostname = "127.0.0.1";
  local = dashboard.origin;
  root = mkdtempSync(join(tmpdir(), "raceiq-lmu-e2e-"));
  await page.addInitScript(() => localStorage.setItem("spectate-scenery", "true"));
});
test.afterEach(async ({ request }) => {
  await selectFolder(request, null);
  rmSync(root, { recursive: true, force: true });
});

test("LMU replay shows the installed track with a bundled car and follows a folder change", async ({ page, request }) => {
  test.setTimeout(150_000);
  const lap = await getSeededLapMeta(request, "lmu");
  const trackId = lap.trackId!;
  const first = installFolder("first");
  writeLmuLayout(first, trackId, surfaces(7));
  await selectFolder(request, first);

  const venue = page.waitForResponse(response => new URL(response.url()).pathname === venuePath);
  await page.goto(replayPath(lap), { waitUntil: "domcontentloaded" });
  const venueResponse = await venue;
  expect(venueResponse.status()).toBe(200);
  expect(new URL(venueResponse.url()).searchParams.get("trackId")).toBe(trackId);
  const elsewhere = await request.get(`${local}${venuePath}?trackId=${encodeURIComponent(trackId)}`, { headers: { Origin: "http://192.168.1.20" } });
  expect(elsewhere.status(), "scene is not served to other devices").toBe(403);
  const { resourceBase } = await venueResponse.json() as { resourceBase: string };
  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-evo-scene-state", "ready", { timeout: 60_000 });
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  await expect(scene).toHaveAttribute("data-scene-error", "");
  await expect(page.locator("canvas[data-evo-scene-visible=true]")).toHaveCount(1);
  const canvas = page.locator("canvas[data-a-model-path]");
  await expect(canvas).not.toHaveAttribute("data-a-model-path", /lmu-scene/);
  await expect(canvas).toHaveAttribute("data-a-wheel-count", "4");

  const second = installFolder("second");
  writeLmuLayout(second, trackId, surfaces(8));
  await selectFolder(request, second);
  const reopened = await request.get(`${local}${venuePath}?trackId=${encodeURIComponent(trackId)}`);
  expect((await reopened.json() as { roadBounds: number[] }).roadBounds[1]).toBe(8);
  expect((await request.get(`${local}${resourceBase}/cell/base`)).status()).toBe(404);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(scene).toHaveAttribute("data-evo-scene-state", "ready", { timeout: 60_000 });
});

for (const { name, status, write } of [
  { name: "no installed tracks", status: 503, write: () => {} },
  { name: "a missing layout", status: 404, write: (folder: string) => writeLmuLayout(folder, "other_2023/other", surfaces(7)) },
  { name: "a protected layout", status: 404, write: (folder: string, id: string) => writeLmuLayout(folder, id, Buffer.alloc(4096, 0xce)) },
  { name: "a truncated layout", status: 422, write: (folder: string, id: string) =>
    writeLmuLayout(folder, id, masFixture({ [`${id.split("/")[1]}.cbash`]: collisionFixture(surfaces(7)).subarray(0, -60) })) },
]) {
  test(`LMU replay keeps the standard replay with ${name}`, async ({ page, request }) => {
    test.setTimeout(90_000);
    const lap = await getSeededLapMeta(request, "lmu");
    const folder = installFolder("broken");
    write(folder, lap.trackId!);
    await selectFolder(request, folder);
    const venue = page.waitForResponse(response => new URL(response.url()).pathname === venuePath);
    await page.goto(replayPath(lap), { waitUntil: "domcontentloaded" });
    expect((await venue).status()).toBe(status);
    const scene = page.locator("[data-spectate-scene]");
    await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
    await expect(scene).toHaveAttribute("data-scene-error", "");
    await expect(page.locator("canvas[data-evo-scene-visible=true]")).toHaveCount(0);
  });
}

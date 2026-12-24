import { expect, test } from "@playwright/test";
import { findTrackCarPairWithTwoLaps, getSeededLaps, lapOptionLabel } from "@raceiq/e2e-support/compare/helpers";
import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import type { DashboardResponse } from "@raceiq/shared/racing/sessions/dashboard";
import { writeFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const SCREENSHOT_DIR = resolve(import.meta.dirname, "..", "..", "..", "assets", "screenshots");

const PAGES = [
  { name: "home", path: "/" },
  { name: "lap-analytics", path: "/f125/sessions", readyText: "Metrics at Cursor" },
  { name: "compare", path: "/f125/compare", hover: ".u-over" },
  { name: "tracks", path: "/f125/tracks" },
  { name: "track-detail-guide", path: "/f125/tracks/19", readyText: "Guide" },
  { name: "car-catalogue-f125-grid", path: "/f125/cars" },
  { name: "car-catalogue-forza", path: "/fm23/cars" },
  { name: "setups", path: "/f125/tracks/19/setups" },
  { name: "setups-ranges", path: "/f125/tracks/19/setups?subtab=ranges" },
  { name: "car-compare-forza", path: "/fm23/cars?compare=1023,1020,3062" },
];


for (const page of PAGES) {
  test(`screenshot: ${page.name}`, async ({ page: p }) => {
    await p.addInitScript(() => localStorage.setItem("forza-onboarding-complete", "true"));
    if (page.name === "compare") {
      test.setTimeout(120_000);
      await expect.poll(async () => (await p.request.get("/api/laps?gameId=f1-2025")).ok(), {
        timeout: 60_000,
        message: "Seeded lap list must be ready before capture",
      }).toBe(true);
    }
    const comparePair = page.name === "compare"
      ? findTrackCarPairWithTwoLaps(await getSeededLaps(p.request, "f1-2025"))
      : null;
    if (page.name === "compare" && !comparePair) {
      throw new Error("No F1 seeded lap pair for compare screenshot");
    }
    const target = page.name === "lap-analytics"
      ? await getSeededLapMeta(p.request, "f1-2025")
      : null;
    const path = comparePair
      ? `/f125/compare?${new URLSearchParams({
          track: comparePair.trackId,
          carA: comparePair.carId,
          lapA: String(comparePair.lapA.id),
          carB: comparePair.carId,
          lapB: String(comparePair.lapB.id),
          cursor: "7",
        })}`
      : target
        ? `/f125/sessions/${target.sessionId}/replay/${target.id}?viz=3d`
        : page.path;
    if (page.name === "home") {
      test.setTimeout(90_000);
      const to = new Date();
      const from = new Date(to.getTime() - 7 * 86_400_000);
      await expect.poll(async () => {
        const response = await p.request.get("/api/dashboard", {
          params: { from: from.toISOString(), to: to.toISOString() },
        });
        if (!response.ok()) return false;
        const dashboard: DashboardResponse = await response.json();
        return dashboard.coverage.metadataComplete;
      }, { timeout: 60_000, message: "Home dashboard metadata must be ready before capture" }).toBe(true);
    }
    await p.goto(path, { waitUntil: "domcontentloaded" });
    if (page.name === "home") {
      await expect(p.locator("[data-game-brand]").first()).toBeVisible();
      await expect(p.locator('[data-responsive-workspace] [aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
      await expect(p.locator('[data-responsive-workspace] [role="alert"]')).toHaveCount(0);
    }
    // Dynamic route IDs avoid coupling screenshots to fixture database IDs.
    if (comparePair) {
      await p.getByRole("combobox", { name: "Lap A", exact: true }).waitFor({ state: "visible" });
      await expect(p.getByRole("combobox", { name: "Lap A", exact: true })).toHaveValue(lapOptionLabel(comparePair.lapA));
      await expect(p.getByRole("combobox", { name: "Lap B", exact: true })).toHaveValue(lapOptionLabel(comparePair.lapB));
      await p.getByTestId("lap-compare-workspace").getByText("Time delta", { exact: true }).waitFor({ state: "visible" });
      await p.getByRole("tab", { name: "Focus View", exact: true }).click();
      await expect(p.getByRole("tab", { name: "Focus View", exact: true })).toHaveAttribute("aria-selected", "true");
    }

    if ("readyText" in page && page.readyText) {
      const ready = p.getByText(page.readyText, { exact: true }).first();
      await ready.waitFor({ state: "visible", timeout: 30_000 });
      await ready.scrollIntoViewIfNeeded();
    }
    if (page.name === "track-detail-guide") {
      await expect(p.getByText("High-altitude circuit", { exact: false })).toBeVisible();
    }
    await p.waitForTimeout(page.name === "compare" ? 8000 : 1500);
    if ("hover" in page && page.hover) {
      const el = p.locator(page.hover).first();
      await el.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
      const box = await el.boundingBox().catch(() => null);
      if (box) {
        await p.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
        await p.waitForTimeout(300);
      }
    }
    await p.screenshot({
      path: `${SCREENSHOT_DIR}/${page.name}.png`,
      fullPage: false,
      timeout: page.name === "lap-analytics" ? 60_000 : undefined,
    });
  });
}

const SPECTATE_SHOTS = [
  { name: "compare-spectate" },
] as const;

for (const shot of SPECTATE_SHOTS) {
  test(`screenshot: ${shot.name}`, async ({ page: p, baseURL }) => {
    test.setTimeout(120_000);
    if (!process.env.F1_25_DIR) throw new Error("compare-spectate needs F1_25_DIR (F1 25 install) for the track scene");
    await p.addInitScript(() => localStorage.setItem("forza-onboarding-complete", "true"));
    await expect.poll(async () => (await p.request.get("/api/laps?gameId=f1-2025")).ok(), {
      timeout: 60_000,
      message: "Seeded lap list must be ready before capture",
    }).toBe(true);
    const pair = findTrackCarPairWithTwoLaps(await getSeededLaps(p.request, "f1-2025"));
    if (!pair) throw new Error("No F1 seeded lap pair for compare screenshot");
    const query = new URLSearchParams({
      track: pair.trackId,
      carA: pair.carId,
      lapA: String(pair.lapA.id),
      carB: pair.carId,
      lapB: String(pair.lapB.id),
    });
    // Installed track scenes are served only to the 127.0.0.1 dashboard origin.
    const origin = new URL(baseURL!);
    origin.hostname = "127.0.0.1";
    await p.goto(new URL(`/f125/compare?${query}&view=spectate`, origin).href, { waitUntil: "domcontentloaded" });
    await expect(p.locator("[data-spectate-playback]")).toBeVisible({ timeout: 30_000 });
    await p.waitForTimeout(2500);
    // At the start both cars overlap; seek to where the laps have separated, then zoom so both are in frame.
    const seek = p.getByRole("slider", { name: "Replay position" });
    const bounds = (await seek.boundingBox())!;
    await seek.click({ position: { x: bounds.width * 0.7, y: bounds.height / 2 } });
    const scenery = p.locator("[data-replay-scenery-toggle]");
    await scenery.click();
    await expect(scenery).toHaveAttribute("aria-checked", "true");
    await p.waitForTimeout(8000);
    await expect(p.getByText("Could not load the F1 25 track scene", { exact: false })).toHaveCount(0);
    // Tilt the chase camera down the track so the cars are seen from behind at an angle, then zoom.
    await p.mouse.move(900, 650);
    await p.mouse.down();
    await p.mouse.move(740, 650 - 190, { steps: 20 });
    await p.mouse.up();
    await p.waitForTimeout(500);
    for (let i = 0; i < 30; i++) {
      await p.mouse.wheel(0, -300);
      await p.waitForTimeout(100);
    }
    await p.waitForTimeout(2500);
    await p.screenshot({ path: `${SCREENSHOT_DIR}/${shot.name}.png`, fullPage: false, timeout: 60_000 });
  });
}

test("screenshot: car-catalogue-f125-table", async ({ page: p }) => {
  await p.addInitScript(() => localStorage.setItem("forza-onboarding-complete", "true"));
  await p.goto("/f125/cars", { waitUntil: "domcontentloaded" });
  await expect(p.getByTestId("logbook-detail")).toBeVisible();
  await p.getByTestId("logbook-shelves").getByRole("button", { expanded: false }).first().click();
  await expect(p.getByTestId("logbook-shelf")).toBeVisible();
  await p.waitForTimeout(1500);
  await p.screenshot({
    path: `${SCREENSHOT_DIR}/car-catalogue-f125-table.png`,
    fullPage: false,
  });
});

test("screenshot: car-catalogue-forza-grid", async ({ page: p }) => {
  await p.addInitScript(() => localStorage.setItem("forza-onboarding-complete", "true"));
  await p.goto("/fm23/cars", { waitUntil: "domcontentloaded" });
  await expect(p.getByTestId("logbook-detail")).toBeVisible();
  await p.getByTestId("logbook-shelves").getByRole("button", { expanded: false }).first().click();
  await expect(p.getByTestId("logbook-shelf")).toBeVisible();
  await p.waitForTimeout(1500);
  await p.screenshot({
    path: `${SCREENSHOT_DIR}/car-catalogue-forza-grid.png`,
    fullPage: false,
  });
});

test("generate screenshots README", async () => {
  const dir = resolve(import.meta.dirname, SCREENSHOT_DIR);
  const images = readdirSync(dir)
    .filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f))
    .sort();

  const lines = ["# Screenshots", ""];
  for (const img of images) {
    const title = img.replace(/\.[^.]+$/, "").replace(/[-_]/g, " ");
    lines.push(`### ${title}`, "", `![${title}](${img})`, "");
  }

  writeFileSync(resolve(dir, "README.md"), lines.join("\n"));
});

import { expect, type Page, test } from "@playwright/test";
import type { DriverProfileOverview, DriverTrait } from "@raceiq/shared/racing/driver-profile/overview";

import { finding, openDriverOverviewSeed, trailBrake } from "../../../support/driver-overview-seed";
import { card, expectTraits, fetchOverview, settledOverview } from "./helpers";

type Seed = ReturnType<typeof openDriverOverviewSeed>;

async function withSeed(gameId: string, body: (seed: Seed) => Promise<void>): Promise<void> {
  const seed = openDriverOverviewSeed(gameId);
  try {
    await body(seed);
  } finally {
    seed.restore();
  }
}

const laps = (count: number, findings: (index: number) => ReturnType<typeof finding>[] | null = () => []) => Array.from({ length: count }, (_, index) => ({ findings: findings(index) }));
const openDriver = (page: Page, prefix = "f125") => page.goto(`/${prefix}/driver`, { waitUntil: "domcontentloaded" });

const currentLaps = laps(10, (index) => [
  trailBrake(2, 4),
  ...(index < 5 ? [finding("driving-coasting", "critical", { timeLossS: 0.3 })] : []),
  ...(index < 8 ? [finding("driving-understeer-scrub", "critical")] : []),
]);

test("E2 both windows give exact scores, changes, strength and next", async ({ page, request }) => {
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    seed.addSession({ daysAgo: 89.9, laps: currentLaps });
    seed.addSession({ daysAgo: 90.1, laps: laps(10, (index) => [trailBrake(2, 4), finding("driving-coasting", "critical"), ...(index < 5 ? [finding("tire-spin-RL", "critical")] : [])]) });
    const overview = await settledOverview(request, "f1-2025");
    expect(overview.traits.map((trait) => [trait.id, trait.current.score, trait.delta])).toEqual([
      ["braking", 50, 50],
      ["trail-braking", 50, 0],
      ["throttle", 100, 50],
      ["consistency", null, null],
      ["tyre-management", 20, -80],
      ["racecraft", null, null],
    ]);

    await openDriver(page);
    await expectTraits(page, overview);
    await expect(card(page, "Strength")).toContainText("Throttle application");
    await expect(card(page, "Strength")).toContainText("Up 50 points on the previous 90 days");
    await expect(card(page, "Next")).toContainText("Tyre management");
    await expect(card(page, "Next")).toContainText("Understeer scrub on 8 of 10 laps");
  });
});

test("E3 current laps only read as new", async ({ page, request }) => {
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    seed.addSession({ daysAgo: 2, laps: currentLaps });
    const overview = await settledOverview(request, "f1-2025");

    await openDriver(page);
    await expectTraits(page, overview);
    await expect(card(page, "Style fingerprint")).toContainText("Braking: 50, New");
    await expect(card(page, "Strength")).toContainText("New");
    await expect(page.getByTestId("driver-fingerprint-previous")).toHaveCount(0);
  });
});

test("E4 analysing remaining laps shows progress and raises coverage", async ({ page, request }) => {
  test.setTimeout(180_000);
  await withSeed("f1-2025", async (seed) => {
    seed.makeRecordedLapsUnanalysed();
    const before = await settledOverview(request, "f1-2025");
    expect(before.coverage.analysedLaps).toBeLessThan(before.coverage.eligibleLaps);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route("**/api/lap-insights/backfill", async (route) => {
      await held;
      await route.continue();
    });

    await openDriver(page);
    const analyse = page.getByRole("button", { name: "Analyse remaining laps" });
    await analyse.click();
    await expect(page.getByRole("status").filter({ hasText: "Analysing laps" })).toBeVisible();
    await expect(analyse).toBeDisabled();
    release();
    await expect(page.getByRole("status").filter({ hasText: "Analysing laps" })).toHaveCount(0, { timeout: 120_000 });

    const after = await fetchOverview(request, "f1-2025");
    expect(after.coverage.analysedLaps).toBeGreaterThan(before.coverage.analysedLaps);
    await expect(card(page, "Style fingerprint")).toContainText(`${after.coverage.analysedLaps} of ${after.coverage.eligibleLaps} laps`);
    await expectTraits(page, after);
  });
});

test("E5 a game with no laps shows an empty state without zero scores", async ({ page, request }) => {
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    const overview = await settledOverview(request, "f1-2025");

    await openDriver(page);
    await expect(page.getByText("No laps yet. Drive a few laps to start your profile.")).toBeVisible();
    await expectTraits(page, overview);
    await expect(page.getByTestId("driver-fingerprint-graph")).toHaveCount(0);
    await expect(card(page, "Style fingerprint")).not.toContainText(": 0,");
    await expect(card(page, "Strength")).toContainText("Shows once two measured traits have different scores.");
  });
});

test("E6 racecraft is measured for F1 25 and unsupported elsewhere", async ({ page }) => {
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    for (const finish of [3, 3, 3, 8, 8]) seed.addSession({ daysAgo: 2, type: "race", laps: laps(1), result: { grid: 5, finish } });
    await openDriver(page);
    await expect(card(page, "Style fingerprint")).toContainText("Racecraft: 60, New");
  });
  await openDriver(page, "acc");
  await expect(card(page, "Style fingerprint").getByRole("listitem").filter({ hasText: "Racecraft: not measured, not supported by this game" }).first()).toBeAttached();
});

test("E8 switching game during a request shows only the new game", async ({ page, request }) => {
  const stale = await settledOverview(request, "f1-2025");
  const next = await settledOverview(request, "acc");
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const { promise: requested, resolve: markRequested } = Promise.withResolvers<void>();
  const { promise: answered, resolve: markAnswered } = Promise.withResolvers<void>();
  await page.route("**/api/drivers/profile/overview", async (route) => {
    if (route.request().headers()["x-game-id"] !== "f1-2025") return route.continue();
    markRequested();
    await held;
    await route.fulfill({ json: { ...stale, career: { ...stale.career, laps: 987_654 } } }).catch(() => undefined);
    markAnswered();
  });

  await openDriver(page);
  await requested;
  await page.evaluate(() => {
    history.pushState({}, "", "/acc/driver");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  release();
  await answered;
  await expect(page.getByRole("region", { name: "Career record" })).toContainText(next.career.laps.toLocaleString("en-US"));
  await expect(page.getByText("987,654")).toHaveCount(0);
});

test("E9 pending sessions show a still-updating note", async ({ page, request }) => {
  const overview = await settledOverview(request, "f1-2025");
  await page.route("**/api/drivers/profile/overview", (route) => route.fulfill({ json: { ...overview, career: { ...overview.career, pendingSessions: 2 } } }));
  await openDriver(page);
  await expect(page.getByText("Still updating: 2 sessions not yet counted.")).toBeVisible();
});

test("E10 mobile width keeps analysis and Details reachable by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    seed.addSession({ daysAgo: 2, laps: [...currentLaps, { findings: null }] });
    await openDriver(page);
    await expect(page.getByTestId("driver-fingerprint-graph")).toBeVisible();
    expect(await page.getByRole("main").evaluate((main) => Math.max(main.scrollWidth - main.clientWidth, document.documentElement.scrollWidth - innerWidth))).toBeLessThanOrEqual(0);

    for (const name of ["Analyse remaining laps", "Details"]) {
      const target = page.getByRole("button", { name, exact: true });
      for (let presses = 0; presses < 80 && !(await target.evaluate((element) => element === document.activeElement)); presses++) await page.keyboard.press("Tab");
      await expect(target).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Run history" })).toBeVisible();
  });
});

test("E11 faults rank by measured loss, with one consistency value and one AI status", async ({ page, request }) => {
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    seed.addSession({ daysAgo: 2, laps: currentLaps });
    const runs = (await (await request.get("/api/drivers/profile/runs", { headers: { "X-Game-Id": "f1-2025" } })).json()) as { configured: boolean };
    expect(runs.configured).toBe(false);

    await openDriver(page);
    const faults = card(page, "What to work on").getByRole("listitem");
    await expect(faults).toHaveCount(2);
    await expect(faults.nth(0)).toContainText("Coasting");
    await expect(faults.nth(0)).toContainText("5 of 10 laps");
    await expect(faults.nth(0)).toContainText("0.30 s lost per affected lap");
    await expect(faults.nth(1)).toContainText("Understeer scrub");
    await expect(faults.nth(1)).toContainText("8 of 10 laps");
    await expect(card(page, "Style fingerprint").getByRole("listitem").filter({ hasText: "Consistency:" })).toHaveCount(1);
    await expect(page.getByText("Provider not configured", { exact: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Refresh AI summary" })).toBeDisabled();
  });
});

test("E13 old laps only, then laps without faults", async ({ page, request }) => {
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    seed.addSession({ daysAgo: 200, laps: laps(10) });
    await settledOverview(request, "f1-2025");
    await openDriver(page);
    await expect(page.getByText("No laps in the last 180 days. Drive again to measure your current form.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Career record" })).toContainText("10");
    await expect(card(page, "Pace trend")).toContainText("No pace laps in the last 180 days.");
  });
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    seed.addSession({ daysAgo: 2, laps: laps(10) });
    await openDriver(page);
    await expect(card(page, "What to work on")).toContainText("No fault recurred in your analysed laps.");
  });
  await withSeed("f1-2025", async (seed) => {
    seed.isolate();
    seed.addSession({ daysAgo: 2, laps: laps(10, () => null) });
    seed.addSession({ daysAgo: 100, laps: laps(10) });
    await openDriver(page);
    await expect(card(page, "What to work on")).toContainText("No laps from the last 90 days have been analysed yet.");
    await expect(card(page, "What to work on")).not.toContainText("No fault recurred");
  });
});

test("E16 graph shape, reasons, previous outline and strength copy follow the measured traits", async ({ page, request }) => {
  const base = await settledOverview(request, "f1-2025");
  const measured = (trait: DriverTrait, current: number, previous: number | null): DriverTrait => ({
    ...trait,
    current: { score: current, samples: 20 },
    previous: { score: previous, samples: previous === null ? 0 : 20 },
    delta: previous === null ? null : current - previous,
    unavailableReason: null,
    topDetector: null,
  });
  const unmeasured = (trait: DriverTrait): DriverTrait => ({ ...trait, current: { score: null, samples: 0 }, previous: { score: null, samples: 0 }, delta: null, unavailableReason: "unsupported-by-game", topDetector: null });
  const six = base.traits.map((trait, index) => measured(trait, 80 - index * 5, 70));
  six[0] = measured(base.traits[0]!, 80, 84);
  const five = six.map((trait, index) => (index === 5 ? unmeasured(trait) : index === 1 ? measured(trait, 75, null) : trait));
  const two = six.map((trait, index) => (index === 0 || index === 2 ? trait : unmeasured(trait)));
  let served: DriverProfileOverview = { ...base, traits: six, strength: "braking", next: "racecraft" };
  await page.route("**/api/drivers/profile/overview", (route) => route.fulfill({ json: served }));
  const shape = page.getByTestId("driver-fingerprint-current");
  const vertices = async () => (await shape.getAttribute("points"))?.split(" ").length;

  await openDriver(page);
  await expectTraits(page, served);
  expect(await vertices()).toBe(6);
  await expect(page.getByTestId("driver-fingerprint-previous")).toHaveCount(1);
  await expect(card(page, "Strength")).toContainText("Down 4 points on the previous 90 days");

  served = { ...served, traits: five, next: "tyre-management" };
  await page.reload({ waitUntil: "domcontentloaded" });
  await expectTraits(page, served);
  expect(await vertices()).toBe(5);
  await expect(page.getByTestId("driver-fingerprint-previous")).toHaveCount(0);

  served = { ...served, traits: two, next: "throttle" };
  await page.reload({ waitUntil: "domcontentloaded" });
  await expectTraits(page, served);
  await expect(page.getByTestId("driver-fingerprint-graph")).toHaveCount(0);
});

import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import deMessages from "@raceiq/client-platform/test-support/messages/de" with { type: "json" };
import { compareQuery } from "@raceiq/e2e-support/compare/interaction-helpers";
import { resetPanelLayouts, seedDock } from "@raceiq/e2e-support/support/panel-layouts";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";

interface Target { prefix: string; lap: LapMeta; best: LapMeta }

const sessionView = (page: Page) => page.getByTestId("time-loss-view");
const panel = (page: Page) => page.getByTestId("time-loss-panel");
const rows = (scope: Locator) => scope.getByTestId("corner-loss-row");
const sessionUrl = ({ prefix, lap }: Target) => `/${prefix}/sessions/${lap.sessionId}/analyse/time-loss`;
const replayUrl = ({ prefix, lap }: Target) => `/${prefix}/sessions/${lap.sessionId}/replay/${lap.id}`;

/** A lap with corner data and a faster valid lap in the same session. */
async function findTarget(request: APIRequestContext, games = SEEDED_GAME_CASES): Promise<Target> {
  for (const game of games) {
    const laps = await (await request.get(`/api/laps?gameId=${game.gameId}`)).json() as LapMeta[];
    for (const sessionId of new Set(laps.map((lap) => lap.sessionId))) {
      const [best, lap] = laps.filter((candidate) => candidate.sessionId === sessionId && candidate.isValid && candidate.lapTime > 30).sort((a, b) => a.lapTime - b.lapTime);
      if (!best || !lap) continue;
      const corners = await request.get(`/api/tracks/${encodeURIComponent(encodeURIComponent(lap.trackId!))}/corners?gameId=${game.gameId}`);
      if (corners.ok() && (await corners.json() as unknown[]).length > 2) return { prefix: game.prefix, lap, best };
    }
  }
  throw new Error("Seed data needs a session with two valid laps and corner data");
}

const dockPanel = (request: APIRequestContext, mode: "replay" | "spectate") => seedDock(request, `${mode}-panel-width`, [`${mode}-time-loss-panel`]);

test.afterEach(({ request }) => resetPanelLayouts(request));

async function openPanel(page: Page, request: APIRequestContext, url: string) {
  await dockPanel(request, "replay");
  await page.goto(url);
  await expect(panel(page)).toBeVisible({ timeout: 60_000 });
}

const readLoss = async (scope: Locator) => {
  await expect(rows(scope).first()).toBeVisible({ timeout: 60_000 });
  return { corners: await rows(scope).allInnerTexts(), gap: await scope.getByTestId("time-loss-gap").innerText() };
};

/** Leaves one valid lap in every lap list the app reads. */
async function keepOneValidLap(page: Page, lapId: number) {
  await page.route(/\/api\/laps(\/review)?\?/, async (route) => {
    const response = await route.fetch();
    const laps = await response.json() as LapMeta[];
    await route.fulfill({ response, json: laps.map((lap) => ({ ...lap, isValid: lap.id === lapId })) });
  });
}

test("Time loss agrees between session analysis, replay and Compare", async ({ page, request }) => {
  const target = await findTarget(request);
  await page.goto(sessionUrl(target));
  const session = await readLoss(sessionView(page));
  const seconds = (text: string) => Number(text.match(/[+-]?\d+\.\d+\s*$/)![0]);
  const total = session.corners.reduce((sum, row) => sum + seconds(row), 0);
  expect(Math.abs(total - Number(session.gap))).toBeLessThanOrEqual(0.005 * (session.corners.length + 1));

  const unrecorded = sessionView(page).getByTestId("time-loss-unrecorded");
  const missing = await unrecorded.count() ? Number((await unrecorded.innerText()).match(/\d+\.\d/)![0]) : 0;
  expect(Math.abs(target.lap.lapTime - target.best.lapTime - Number(session.gap) - missing)).toBeLessThan(0.55);

  await openPanel(page, request, replayUrl(target));
  expect(await readLoss(panel(page))).toEqual(session);
  await expect(page.getByTestId("time-loss-reference")).toContainText(`Lap ${target.best.lapNumber} `);

  await dockPanel(request, "spectate");
  await page.goto(`/${target.prefix}/compare?${compareQuery({ lapA: target.lap, lapB: target.best } as Parameters<typeof compareQuery>[0])}&view=spectate`);
  expect(await readLoss(panel(page))).toEqual(session);

  await page.getByRole("tablist", { name: "Comparison views" }).getByRole("tab", { name: "Time loss", exact: true }).click();
  expect(await readLoss(page.getByRole("tabpanel", { name: "Time loss" }))).toEqual(session);

  await page.goto(`/${target.prefix}/compare?${compareQuery({ lapA: target.best, lapB: target.lap } as Parameters<typeof compareQuery>[0])}&view=spectate`);
  await expect(page.getByTestId("time-loss-reference")).toContainText(`Lap ${target.lap.lapNumber} `, { timeout: 60_000 });
  expect(Number((await readLoss(panel(page))).gap)).toBeCloseTo(-Number(session.gap), 1);
});

test("Time loss fits the page and shows every lap's line through a selected corner", async ({ page, request }) => {
  const target = await findTarget(request);
  const laps = await (await request.get(`/api/laps?gameId=${target.lap.gameId}`)).json() as LapMeta[];
  const others = laps.filter((lap) => lap.sessionId === target.lap.sessionId && lap.isValid && lap.lapTime > 0 && lap.trackId === target.lap.trackId && lap.id !== target.lap.id && lap.id !== target.best.id);
  const view = sessionView(page);
  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(size);
    await page.goto(sessionUrl(target));
    await readLoss(view);
    for (const part of [rows(view).last(), page.getByTestId("corner-card"), page.getByTestId("time-loss-map")]) {
      const box = (await part.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    }
  }

  await expect(view.getByTestId("lap-line")).toHaveCount(0);
  await rows(view).nth(1).click();
  await expect(view.getByTestId("reference-line")).toHaveCount(1);
  await expect(view.getByTestId("lap-line")).toHaveCount(others.length, { timeout: 30_000 });
  await rows(view).nth(1).click();
  await expect(view.getByTestId("reference-line")).toHaveCount(0);
});

test("Experiments review shows the time loss of its laps", async ({ page, request }) => {
  const target = await findTarget(request, SEEDED_GAME_CASES.filter(({ gameId }) => gameId === "acc" || gameId === "ac-evo"));
  const { gameId, carId, trackId } = target.lap;
  await page.goto(sessionUrl(target));
  const session = await readLoss(sessionView(page));
  const created = await request.post("/api/experiments", { data: { gameId, name: `Time loss ${Date.now()}`, carId, trackId, carName: "Car", trackName: "Track", focus: "car", baseSetupPath: null } });
  expect(created.status()).toBe(201);
  const { id } = await created.json() as { id: number };
  const lapIds = [target.lap.id, target.best.id];
  try {
    const version = await request.post(`/api/experiments/${id}/versions`, { data: { label: "v1", parentVersionId: null, setupPath: null, engine: null } });
    expect(version.status()).toBe(201);
    const [{ id: versionId }] = await (await request.get(`/api/experiments/${id}/versions`)).json() as { id: number }[];
    expect((await request.post(`/api/experiments/${id}/import-laps`, { data: { lapIds, experimentVersionId: versionId } })).status()).toBe(201);
    await page.goto(`/${target.prefix}/experiments/${id}/review?versionId=${versionId}`);
    await page.getByRole("button", { name: "Time loss", exact: true }).click();
    await expect(page).toHaveURL(/view=time-loss/);
    await page.reload();
    expect(await readLoss(sessionView(page))).toEqual(session);
    await page.setViewportSize({ width: 1150, height: 900 });
    await expect.poll(async () => (await page.getByTestId("time-loss-map").boundingBox())!.height).toBeGreaterThan(150);
    await expect(rows(sessionView(page)).first()).toBeInViewport();
  } finally {
    await request.post(`/api/experiments/${id}/undo`);
    await request.patch(`/api/experiments/${id}`, { data: { status: "archived" } });
  }
});

test("Time loss marker follows playback and corners move the replay", async ({ page, request }) => {
  await openPanel(page, request, replayUrl(await findTarget(request)));
  const marker = page.getByTestId("map-playhead");
  const clock = page.locator("[data-spectate-playback]");
  await expect(marker).toHaveAttribute("cx", /\d/, { timeout: 60_000 });
  await expect(page.locator("[data-replay-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });

  const start = await marker.getAttribute("cx");
  await clock.getByRole("button", { name: /^Play/ }).first().click();
  await expect.poll(() => marker.getAttribute("cx")).not.toBe(start);

  const row = rows(panel(page)).nth(2);
  await expect(row).not.toHaveAttribute("aria-current", "true");
  const before = Number(await clock.getAttribute("data-time"));
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect.poll(async () => Number(await clock.getAttribute("data-time"))).toBeGreaterThan(before + 1);
  const label = (await row.locator("span").first().innerText()).trim();
  await expect(page.getByTestId("corner-card")).toContainText(label);
});

test("Time loss explains a session without a second valid lap", async ({ page, request }) => {
  const target = await findTarget(request);
  await keepOneValidLap(page, target.lap.id);
  await openPanel(page, request, replayUrl(target));
  await expect(panel(page)).toHaveText("Time loss needs a second valid lap in this session.", { timeout: 30_000 });
  await page.goto(sessionUrl(target));
  await expect(page.getByText("Time loss needs a second valid lap in this session.")).toBeVisible({ timeout: 30_000 });
});

test("Time loss keeps its lap list when a lap has no other lap on its route", async ({ page, request }) => {
  const target = await findTarget(request);
  await page.route(/\/api\/laps(\/review)?\?/, async (route) => {
    const response = await route.fetch();
    const laps = await response.json() as LapMeta[];
    await route.fulfill({ response, json: laps.map((lap) => lap.id === target.lap.id ? { ...lap, freeRoamRun: { routeId: "another-route" } } : { ...lap, isValid: lap.isValid && lap.id === target.best.id }) });
  });
  await page.goto(sessionUrl(target));
  await expect(page.getByText("Time loss needs a second valid lap in this session.")).toBeVisible({ timeout: 30_000 });
  const laps = page.getByRole("region", { name: "Laps" }).getByRole("button");
  await expect(laps.filter({ hasText: "best" })).toHaveCount(2);
});

test("Time loss shows the whole lap when a track has no corner data", async ({ page, request }) => {
  const target = await findTarget(request);
  await page.route(/\/api\/tracks\/.+\/corners/, (route) => route.fulfill({ json: [] }));
  await page.goto(sessionUrl(target));
  await expect(sessionView(page).getByTestId("time-loss-no-corners")).toBeVisible({ timeout: 60_000 });
  await expect(sessionView(page).getByTestId("time-loss-gap")).toHaveText(/^\+\d/);
  await openPanel(page, request, replayUrl(target));
  await expect(panel(page).getByTestId("time-loss-no-corners")).toBeVisible({ timeout: 60_000 });
  await expect(panel(page).getByTestId("time-loss-map")).toBeVisible();
  await expect(rows(panel(page))).toHaveCount(0);
});

test("Time loss recovers from a telemetry failure", async ({ page, request }) => {
  const target = await findTarget(request);
  let failing = true;
  await page.route("**/api/laps/aligned-telemetry**", (route) => failing ? route.fulfill({ status: 500, json: { error: "unavailable" } }) : route.continue());
  for (const [url, scope] of [[sessionUrl(target), sessionView(page)], [replayUrl(target), panel(page)]] as const) {
    failing = true;
    if (url === replayUrl(target)) await openPanel(page, request, url);
    else await page.goto(url);
    const alert = scope.getByRole("alert");
    await expect(alert).toContainText("Could not load telemetry for these laps.", { timeout: 60_000 });
    failing = false;
    await alert.getByRole("button", { name: "Retry" }).click();
    await expect(scope.getByTestId("time-loss-map")).toBeVisible({ timeout: 60_000 });
  }
});

test("Laps from different tracks never open a Time loss comparison", async ({ page, request }) => {
  const target = await findTarget(request);
  await page.route(/\/api\/laps\?/, async (route) => {
    const response = await route.fetch();
    const laps = await response.json() as LapMeta[];
    await route.fulfill({ response, json: laps.map((lap) => lap.id === target.best.id ? { ...lap, trackId: "another-track" } : lap) });
  });
  await dockPanel(request, "spectate");
  await page.goto(`/${target.prefix}/compare?${compareQuery({ lapA: target.lap, lapB: target.best } as Parameters<typeof compareQuery>[0])}&view=spectate`);
  await expect(page.getByText("Select two laps above to compare", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("#spectate-time-loss-panel")).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("Time loss is translated and fits a phone", async ({ page, request }) => {
  const target = await findTarget(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), language: "de" } });
  });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  await page.goto(sessionUrl(target));
  await readLoss(sessionView(page));
  await expect(sessionView(page).getByRole("heading", { name: new RegExp(deMessages.time_loss_corners) })).toBeVisible();
  await expect(sessionView(page).getByRole("img", { name: deMessages.time_loss_map_label })).toBeVisible();
  await expect(sessionView(page)).not.toContainText(/\b(against|Corners|Slowest|Reference|Metres|invalid|best)\b/);
  expect(await fits()).toBe(true);

  await openPanel(page, request, replayUrl(target));
  await readLoss(panel(page));
  await expect(panel(page)).toContainText(deMessages.time_loss_against);
  await expect(panel(page)).not.toContainText(/\b(against|Corners|Slowest|Reference)\b/);
  expect(await panel(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await fits()).toBe(true);
});

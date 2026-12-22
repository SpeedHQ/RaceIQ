import { expect, test, type APIRequestContext, type Page, type Request } from "@playwright/test";
import type { LapMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";

const REVIEW_GAMES = SEEDED_GAME_CASES.filter((game) => game.gameId === "acc" || game.gameId === "ac-evo");

const viewLink = (page: Page, name: "Debrief" | "Overview" | "Issues" | "Analyse" | "Coaching") =>
  page.getByRole("navigation", { name: "Analyse", exact: true }).getByRole("link", { name, exact: true });

function alignedBody(request: Request): { ids: number[]; step: number; start?: number; end?: number } | null {
  if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/laps/aligned-telemetry") return null;
  return request.postDataJSON() as { ids: number[]; step: number; start?: number; end?: number };
}

async function dragTelemetryLane(page: Page): Promise<void> {
  const lanes = page.locator("[data-track-telemetry-lane] .u-over");
  await expect.poll(() => lanes.count(), { timeout: 30_000 }).toBeGreaterThan(1);
  const lane = lanes.nth(1);
  const box = await lane.boundingBox();
  if (!box) throw new Error("Track telemetry lane has no bounds");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.55, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.2, y, { steps: 10 });
  await page.mouse.up();
}

for (const game of REVIEW_GAMES.filter((game) => game.gameId === "acc")) {
  test(`Analyse session review reuses base telemetry for ${game.gameId}`, async ({ page, request }) => {
    test.setTimeout(60_000);
    const browserErrors = collectBrowserErrors(page);
    const lapsResponse = await request.get(`/api/laps?gameId=${game.gameId}`);
    expect(lapsResponse.ok()).toBe(true);
    const laps = (await lapsResponse.json()) as LapMeta[];
    const sessions = [...new Set(laps.filter((lap) => lap.isValid).map((lap) => lap.sessionId))];
    let sessionId: number | undefined;
    let expectedIds: number[] = [];
    for (const candidateSessionId of sessions) {
      const reviewResponse = await request.get(`/api/laps/review?gameId=${game.gameId}&sessionId=${candidateSessionId}&limit=5`);
      expect(reviewResponse.ok()).toBe(true);
      const evaluationLaps = (await reviewResponse.json()) as LapMeta[];
      if (evaluationLaps.length > 0) {
        sessionId = candidateSessionId;
        expectedIds = evaluationLaps.map((lap) => lap.id);
        break;
      }
    }
    expect(sessionId, `${game.gameId} seeded data needs a session with reviewable laps`).toBeDefined();
    if (sessionId == null) throw new Error(`${game.gameId} seeded data has no reviewable session`);

    const alignedRequests: Array<{ ids: number[]; step: number; start?: number; end?: number }> = [];
    let semanticRequests = 0;
    page.on("request", (candidate) => {
      const body = alignedBody(candidate);
      if (body) alignedRequests.push(body);
      if (candidate.method() === "GET" && new URL(candidate.url()).pathname.endsWith("/semantic-telemetry")) semanticRequests += 1;
    });

    const baseResponse = page.waitForResponse((response) => alignedBody(response.request())?.step === 1);
    await page.goto(`/${game.prefix}/sessions/analyse?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    expect((await baseResponse).ok()).toBe(true);
    await expect(viewLink(page, "Overview")).toBeVisible({ timeout: 30_000 });
    await expect(viewLink(page, "Issues")).toBeVisible();
    const baseRequests = alignedRequests.filter((entry) => entry.step === 1);
    expect(baseRequests.length).toBeGreaterThan(0);
    expect(baseRequests.every((entry) => [...entry.ids].sort((a, b) => a - b).join(",") === [...expectedIds].sort((a, b) => a - b).join(","))).toBe(true);
    expect(semanticRequests).toBe(0);

    await viewLink(page, "Issues").click();
    await expect(page).toHaveURL(/\/analyse\/issues(?:\?|$)/);
    await expect(page.getByText("Detected from telemetry", { exact: true })).toBeVisible();
    await viewLink(page, "Overview").click();
    await expect(page).not.toHaveURL(/\/analyse\/issues/);
    await expect(page.getByText("Detected from telemetry", { exact: true })).toHaveCount(0);

    await expect(page.getByRole("button", { name: /^Sector \d+$/ })).toHaveCount(0);
    await expect(page.getByTestId("stint-analysis")).toHaveCount(0);
    await viewLink(page, "Debrief").click();
    await expect(page).toHaveURL(/\/analyse(?:\?|$)/);
    await expect(page.getByTestId("stint-analysis")).toBeVisible();
    await viewLink(page, "Analyse").click();
    await expect(page.getByRole("button", { name: "Consistency", exact: true })).toBeVisible();
    await viewLink(page, "Overview").click();

    const baseRequestsAfterInteraction = alignedRequests.filter((entry) => entry.step === 1);
    expect(baseRequestsAfterInteraction.length).toBeGreaterThan(0);
    expect(baseRequestsAfterInteraction.every((entry) => [...entry.ids].sort((a, b) => a - b).join(",") === [...expectedIds].sort((a, b) => a - b).join(","))).toBe(true);
    expect(semanticRequests).toBe(0);

    await viewLink(page, "Analyse").click();
    const detailResponse = page.waitForResponse((response) => alignedBody(response.request())?.step === 0.1);
    await dragTelemetryLane(page);
    expect((await detailResponse).ok()).toBe(true);
    const detail = alignedRequests.findLast((entry) => entry.step === 0.1);
    expect(detail?.ids ? [...detail.ids].sort((a, b) => a - b) : detail?.ids).toEqual([...expectedIds].sort((a, b) => a - b));
    expect(detail?.start).toBeLessThan(detail?.end ?? 0);

    const baseRequestsAtEnd = alignedRequests.filter((entry) => entry.step === 1);
    expect(baseRequestsAtEnd.length).toBeGreaterThan(0);
    expect(baseRequestsAtEnd.every((entry) => [...entry.ids].sort((a, b) => a - b).join(",") === [...expectedIds].sort((a, b) => a - b).join(","))).toBe(true);
    expect(semanticRequests).toBe(0);
    expect(browserErrors.errors, `unexpected browser errors for ${game.gameId} review`).toEqual([]);
  });
}

for (const game of REVIEW_GAMES) {
  test(`Analyse lap header returns to session review for ${game.gameId}`, async ({ page, request }) => {
    const target = await getSeededLapMeta(request, game.gameId);
    const lapsResponse = await request.get(`/api/laps?gameId=${game.gameId}`);
    expect(lapsResponse.ok()).toBe(true);
    const targetLap = ((await lapsResponse.json()) as LapMeta[]).find((lap) => lap.id === target.id);
    if (!targetLap || targetLap.sessionId == null || !targetLap.trackId || !targetLap.carId) {
      throw new Error(`Seeded target lap ${target.id} has incomplete route metadata`);
    }
    const reviewResponse = await request.get(`/api/laps/review?gameId=${game.gameId}&sessionId=${targetLap.sessionId}&limit=5`);
    expect(reviewResponse.ok()).toBe(true);
    const eligibleLaps = await reviewResponse.json() as LapMeta[];
    if (game.gameId === "ac-evo") {
      expect(eligibleLaps, "AC Evo target session has no eligible default review laps").toEqual([]);
    } else {
      expect(eligibleLaps.length, "ACC target session has eligible default review laps").toBeGreaterThan(0);
    }

    await page.goto(`/${game.prefix}/sessions/${targetLap.sessionId}/analyse?track=${encodeURIComponent(targetLap.trackId)}&car=${encodeURIComponent(targetLap.carId)}&lap=${targetLap.id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Analyse Session", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${game.prefix}/sessions/${targetLap.sessionId}/analyse(?:\\?|$)`));
    const sessionUrl = new URL(page.url());
    for (const parameter of ["lap", "track", "car"]) {
      expect(sessionUrl.searchParams.has(parameter), `Analyse Session clears explicit ${parameter} selection`).toBe(false);
    }
    if (game.gameId === "ac-evo") {
      await expect(page.getByText("No valid laps are available for review.", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Back to Sessions", exact: true })).toBeVisible();
      await expect(viewLink(page, "Overview")).toBeHidden();
      expect(new URL(page.url()).searchParams.has("laps")).toBe(false);
      expect(new URL(page.url()).searchParams.has("primary")).toBe(false);
    } else {
      await expect(viewLink(page, "Overview")).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.get("laps")?.split(",").sort())
        .toEqual(eligibleLaps.map((lap) => String(lap.id)).sort());
    }
  });

}

test("Analyse session review excludes invalid defaults but preserves explicit ac-evo inspection", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const lapsResponse = await request.get("/api/laps?gameId=ac-evo");
  expect(lapsResponse.ok()).toBe(true);
  const laps = (await lapsResponse.json()) as LapMeta[];
  const sessionId = laps.find((lap) => lap.invalidReason === "track limits")?.sessionId;
  expect(sessionId, "AC Evo seed needs a session with track-limit violations").toBeDefined();
  if (sessionId == null) throw new Error("AC Evo seed has no invalid session");
  const sessionLaps = laps.filter((lap) => lap.sessionId === sessionId);
  expect(sessionLaps.every((lap) => !lap.isValid && lap.invalidReason != null)).toBe(true);

  const reviewResponse = await request.get(`/api/laps/review?gameId=ac-evo&sessionId=${sessionId}&limit=5`);
  expect(reviewResponse.ok()).toBe(true);
  expect(await reviewResponse.json()).toEqual([]);

  const expectedLaps = [...sessionLaps].sort((a, b) => a.lapTime - b.lapTime).slice(0, 5);
  const heavyReads: string[] = [];
  page.on("request", (request) => {
    if (alignedBody(request)) heavyReads.push(request.url());
  });
  await page.goto(`/ac-evo/sessions/${sessionId}/analyse`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("No valid laps are available for review.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to Sessions", exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has("laps")).toBe(false);
  expect(heavyReads, "invalid-only default review does not load telemetry").toEqual([]);

  const query = new URLSearchParams({
    laps: JSON.stringify(expectedLaps.map((lap) => lap.id).join(",")),
    primary: String(expectedLaps[0]!.id),
  });
  const alignedResponse = page.waitForResponse((response) => alignedBody(response.request())?.step === 1);
  await page.goto(`/ac-evo/sessions/${sessionId}/analyse?${query}`, { waitUntil: "domcontentloaded" });
  expect((await alignedResponse).ok()).toBe(true);
  await expect(viewLink(page, "Overview")).toBeVisible();
  await expect(viewLink(page, "Analyse")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`primary=${expectedLaps[0]!.id}(?:&|$)`));
  await expect(page.getByRole("region", { name: "Work on next" })).toContainText("No valid laps are available for review.");
  await viewLink(page, "Overview").click();
  await page.getByRole("button", { name: `Laps: ${expectedLaps.length} · Primary: Lap ${expectedLaps[0]!.lapNumber}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Choose laps to display" });
  await expect(dialog).toBeVisible();
  for (const lap of expectedLaps) {
    await expect(dialog.getByRole("checkbox", { name: `Display Lap ${lap.lapNumber}`, exact: true })).toBeChecked();
  }
  await expect(dialog.getByText("Invalid", { exact: true })).toHaveCount(sessionLaps.length);
  const primary = expectedLaps[expectedLaps.length - 1]!;
  await dialog.getByRole("radio", { name: `Primary Lap ${primary.lapNumber}`, exact: true }).check();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`primary=${primary.id}(?:&|$)`));
  await expect(page.getByRole("button", { name: `Analyse lap ${primary.lapNumber}`, exact: true })).toBeVisible();
  const unchanged = await request.get(`/api/laps?gameId=ac-evo&sessionId=${sessionId}`);
  expect(((await unchanged.json()) as LapMeta[]).sort((a, b) => a.id - b.id).map((lap) => [lap.id, lap.isValid, lap.invalidReason]))
    .toEqual([...sessionLaps].sort((a, b) => a.id - b.id).map((lap) => [lap.id, lap.isValid, lap.invalidReason]));
  expect(browserErrors.errors, "unexpected browser errors for invalid AC Evo session").toEqual([]);
});
 
test("Analyse session route rejects mixed session and lap selections", async ({ page }) => {
  await page.goto("/acc/sessions/analyse?session=1&lap=2", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Invalid Analyse selection" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("Session selection must contain only a positive session ID.");
});

test("seeded iRacing IBT debrief shows incident report and overview omits end-of-lap tires", async ({ page, request }, testInfo) => {
  // The seed imports packages/test-fixtures/artifacts/sessions/iracing-navarra-mx5-2026-10-19.ibt through the production preview/commit
  // workflow (import.spec.ts covers that path), so this read-only test reuses it instead of re-importing 57 MB.
  const lapsResponse = await request.get("/api/laps?gameId=iracing");
  expect(lapsResponse.ok()).toBe(true);
  const ibtLaps = ((await lapsResponse.json()) as LapMeta[]).filter((lap) => lap.source === "ibt");
  const sessionId = ibtLaps[0]?.sessionId;
  if (sessionId == null) throw new Error("Seed is missing the Navarra IBT session");
  const incidentResponse = await request.get(`/api/iracing/sessions/${sessionId}/incidents`);
  expect(incidentResponse.ok()).toBe(true);
  const incidentReport = await incidentResponse.json() as { observedIncidentPoints: number | null };
  await page.goto(`/iracing/sessions/${sessionId}/analyse`, { waitUntil: "domcontentloaded" });
  await expect(viewLink(page, "Overview")).toBeVisible();
  const report = page.getByRole("region", { name: "Incident report", exact: true });
  await expect(report).toHaveCount(1);
  await expect(report.getByText("Observed incident points", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(report.locator("dd").first()).toHaveText(incidentReport.observedIncidentPoints === null ? "—" : String(incidentReport.observedIncidentPoints));
  await expect(page.getByText("Tires at end of lap", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Detected from telemetry", { exact: true })).toHaveCount(0);
  await viewLink(page, "Issues").click();
  await expect(page).toHaveURL(/\/analyse\/issues(?:\?|$)/);
  await expect(page.getByText("Detected from telemetry", { exact: true })).toBeVisible();
  await expect(report).toHaveCount(0);
  await viewLink(page, "Overview").click();
  await expect(page.getByText("Tires at end of lap", { exact: true })).toHaveCount(0);
  await expect(report).toHaveCount(0);
  await viewLink(page, "Debrief").click();
  await expect(report).toHaveCount(1);
  await report.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("incident-report-placement.png") });

  await page.route("**/api/laps?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("sessionId") !== String(sessionId)) return route.continue();
    const response = await route.fetch();
    const laps = await response.json() as LapMeta[];
    await route.fulfill({ response, json: laps.map((lap) => ({ ...lap, isValid: false })) });
  });
  await page.goto(`/iracing/sessions/${sessionId}/analyse`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status").filter({ hasText: /no valid laps/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /back to sessions/i })).toBeVisible();
  await expect(report).toHaveCount(1);
  await expect(report.locator("dd").first()).toHaveText(incidentReport.observedIncidentPoints === null ? "—" : String(incidentReport.observedIncidentPoints));
  await page.goto(`/iracing/sessions/${sessionId}/analyse?laps=99999999`, { waitUntil: "domcontentloaded" });
  await expect(report).toHaveCount(1);
  await expect(report.locator("dd").first()).toHaveText(incidentReport.observedIncidentPoints === null ? "—" : String(incidentReport.observedIncidentPoints));
  await page.unroute("**/api/laps?**");

  const replayLap = ibtLaps.find((lap) => lap.lapNumber === 3);
  if (!replayLap) throw new Error("Seeded IBT is missing its complete third lap");
  await page.goto(`/iracing/sessions/${sessionId}/replay/${replayLap.id}`, { waitUntil: "domcontentloaded" });
  const timeline = page.getByRole("slider", { name: "Replay position", exact: true });
  await expect(timeline).toBeVisible();
  await expect.poll(async () => Number(await timeline.getAttribute("max"))).toBeGreaterThan(120);
  const playback = page.getByRole("region", { name: "Replay playback", exact: true });
  await expect(playback).toBeVisible();
  await page.getByRole("combobox", { name: "Playback speed", exact: true }).selectOption("4");
  await page.screenshot({ path: testInfo.outputPath("original-ibt-replay.png") });
  await playback.getByRole("button", { name: "Play replay", exact: true }).click();
  await expect.poll(async () => Number(await playback.getAttribute("data-time"))).toBeGreaterThan(2);
  await playback.getByRole("button", { name: "Pause replay", exact: true }).click();
  await expect(playback).toHaveAttribute("data-playing", "false");
});
test("Session Analyse selection cancel, apply and reload preserve primary lap", async ({ page, request }) => {
  const response = await request.get("/api/laps?gameId=acc");
  expect(response.ok()).toBe(true);
  const laps = await response.json() as LapMeta[];
  let selected: LapMeta[] = [];
  for (const sessionId of new Set(laps.map((lap) => lap.sessionId))) {
    const review = await request.get(`/api/laps/review?gameId=acc&sessionId=${sessionId}&limit=5`);
    expect(review.ok()).toBe(true);
    const candidates = await review.json() as LapMeta[];
    if (candidates.length >= 2) {
      selected = candidates.slice(0, 2);
      break;
    }
  }
  expect(selected.length, "ACC seed needs a session with two reviewable laps").toBe(2);
  const [first, second] = selected as [LapMeta, LapMeta];
  await page.goto(`/acc/sessions/${first.sessionId}/analyse/overview`, { waitUntil: "domcontentloaded" });
  const selectionButton = page.getByRole("button", { name: /^Laps: \d+ · Primary: Lap / });
  await expect(selectionButton).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has("primary")).toBe(true);
  const initialUrl = page.url();
  await selectionButton.click();
  const dialog = page.getByRole("dialog", { name: "Choose laps to display" });
  await expect(dialog).toBeVisible();
  const firstCheckbox = dialog.getByRole("checkbox", { name: `Display Lap ${first.lapNumber}`, exact: true });
  await firstCheckbox.setChecked(!(await firstCheckbox.isChecked()));
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(page.url()).toBe(initialUrl);

  await selectionButton.click();
  for (const checkbox of await dialog.getByRole("checkbox").all()) await checkbox.uncheck();
  await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: `Display Lap ${first.lapNumber}`, exact: true }).check();
  await dialog.getByRole("checkbox", { name: `Display Lap ${second.lapNumber}`, exact: true }).check();
  await dialog.getByRole("radio", { name: `Primary Lap ${second.lapNumber}`, exact: true }).check();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(selectionButton).toHaveText(`Laps: 2 · Primary: Lap ${second.lapNumber}`);
  const expectedIds = selected.map((lap) => String(lap.id)).sort();
  expect(new URL(page.url()).searchParams.get("laps")?.split(",").sort()).toEqual(expectedIds);
  expect(new URL(page.url()).searchParams.get("primary")).toBe(String(second.id));
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(selectionButton).toHaveText(`Laps: 2 · Primary: Lap ${second.lapNumber}`);
  expect(new URL(page.url()).searchParams.get("laps")?.split(",").sort()).toEqual(expectedIds);
});

test("Session Analyse rejects malformed selections and reports missing sessions", async ({ page }) => {
  for (const search of [
    "session=-1",
    "session=1&laps=1,1&primary=1",
    "session=1&laps=1,2,3,4,5,6&primary=1",
    "session=1&laps=1,2&primary=3",
    "session=1&laps=bad&primary=1",
  ]) {
    await page.goto(`/acc/sessions/analyse?${search}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Invalid Analyse selection" })).toBeVisible();
  }
  await page.goto("/acc/sessions/999999999/analyse", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert")).toHaveText("Session not found.");
  await page.getByRole("button", { name: "Back to Sessions", exact: true }).click();
  await expect(page).toHaveURL(/\/acc\/sessions\/?$/);
});

async function reviewableAccLaps(request: import("@playwright/test").APIRequestContext, count: number): Promise<LapMeta[]> {
  const response = await request.get("/api/laps?gameId=acc");
  expect(response.ok()).toBe(true);
  const laps = await response.json() as LapMeta[];
  for (const sessionId of new Set(laps.map((lap) => lap.sessionId))) {
    const review = await request.get(`/api/laps/review?gameId=acc&sessionId=${sessionId}&limit=5`);
    expect(review.ok()).toBe(true);
    const candidates = await review.json() as LapMeta[];
    if (candidates.length >= count) return candidates.slice(0, count);
  }
  throw new Error(`ACC seed needs a session with ${count} reviewable laps`);
}

test("Session Analyse Coaching view maps the personal racing line and compares each selected lap against it", async ({ page, request }) => {
  test.setTimeout(120_000);
  const selected = await reviewableAccLaps(request, 2);
  const byLapNumber = [...selected].sort((a, b) => a.lapNumber - b.lapNumber);
  const [first, second] = selected as [LapMeta, LapMeta];
  await page.goto(`/acc/sessions/${first.sessionId}/analyse/overview`, { waitUntil: "domcontentloaded" });
  const selectionButton = page.getByRole("button", { name: /^Laps: \d+ · Primary: Lap / });
  await expect(selectionButton).toBeVisible();
  await selectionButton.click();
  const dialog = page.getByRole("dialog", { name: "Choose laps to display" });
  for (const checkbox of await dialog.getByRole("checkbox").all()) await checkbox.uncheck();
  await dialog.getByRole("checkbox", { name: `Display Lap ${first.lapNumber}`, exact: true }).check();
  await dialog.getByRole("checkbox", { name: `Display Lap ${second.lapNumber}`, exact: true }).check();
  await dialog.getByRole("radio", { name: `Primary Lap ${first.lapNumber}`, exact: true }).check();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(dialog).toBeHidden();

  await viewLink(page, "Coaching").click();
  await expect(page).toHaveURL(/\/analyse\/coaching(?:\?|$)/);
  await expect(page.getByTestId("coaching-view")).toBeVisible();

  const trend = page.getByTestId("racing-line-trend");
  const status = page.getByTestId("racing-line-trend-status");
  await expect(trend.or(status)).toBeVisible({ timeout: 90_000 });
  if (await status.isVisible()) {
    test.info().annotations.push({ type: "racing-line", description: `seeded line not ready: ${await status.getAttribute("data-status")}` });
    await expect(status).not.toHaveText("");
    return;
  }

  const corners = page.getByTestId("racing-line-trend-corner");
  expect(await corners.count()).toBeGreaterThan(0);
  const rowIds = (corner: ReturnType<typeof corners.first>) => corner.getByTestId("racing-line-trend-lap-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-lap-id")));
  await expect(corners.first().getByTestId("racing-line-trend-target")).toBeVisible();
  expect(await rowIds(corners.first())).toEqual(byLapNumber.map((lap) => String(lap.id)));
  expect(await rowIds(corners.last())).toEqual(byLapNumber.map((lap) => String(lap.id)));

  const map = page.getByTestId("racing-line-map");
  await expect(map).toBeVisible();

  const mapSvg = page.getByTestId("coaching-track-map").locator("svg").first();
  const baseViewBox = await mapSvg.getAttribute("viewBox");
  const chartLane = page.getByTestId("coaching-trace-chart").locator("[data-track-telemetry-lane]").first();
  await expect(chartLane).toBeVisible();
  const laneBox = await chartLane.boundingBox();
  expect(laneBox).not.toBeNull();
  await page.mouse.move(laneBox!.x + laneBox!.width * 0.45, laneBox!.y + laneBox!.height / 2);
  await expect(page.getByTestId("coaching-track-map").getByTestId("track-map-cursor")).toBeVisible();
  await expect(page.getByTestId("coaching-trace-readout")).not.toHaveText(/Hover/);
  await expect.poll(async () => mapSvg.getAttribute("viewBox")).not.toBe(baseViewBox);

  const cornerCount = await corners.count();
  for (let position = 0; position < cornerCount; position++) {
    const corner = await corners.nth(position).getAttribute("data-corner");
    const markers = map.locator(`[data-corner="${corner}"]:is([data-kind="brake"], [data-kind="apex"], [data-kind="full-throttle"])`);
    await expect.poll(async () => [...new Set(await markers.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-kind"))))].sort()).toEqual(["apex", "brake", "full-throttle"]);
  }
  const firstCorner = await corners.first().getAttribute("data-corner");
  const mapGroup = map.locator(`[data-corner="${firstCorner}"][data-selected]`);
  await expect(mapGroup).toHaveCount(0);
  await corners.first().getByTestId("racing-line-trend-corner-header").click();
  await expect(mapGroup).toHaveCount(1);
  await corners.first().getByTestId("racing-line-trend-corner-header").click();
  await expect(mapGroup).toHaveCount(0);

  await selectionButton.click();
  await dialog.getByRole("checkbox", { name: `Display Lap ${second.lapNumber}`, exact: true }).uncheck();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => rowIds(corners.first())).toEqual([String(first.id)]);
  await expect(page.getByTestId("racing-line-trend")).toBeVisible();
});

test("Session Analyse offers no Coaching view for iRacing", async ({ page, request }) => {
  const response = await request.get("/api/laps?gameId=iracing");
  expect(response.ok()).toBe(true);
  const sessionId = ((await response.json()) as LapMeta[]).find((lap) => lap.source === "ibt")?.sessionId;
  if (sessionId == null) throw new Error("Seed is missing the Navarra IBT session");
  await page.goto(`/iracing/sessions/${sessionId}/analyse/coaching`, { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(new RegExp(`/iracing/sessions/${sessionId}/analyse(?:\\?|$)`));
  await viewLink(page, "Analyse").click();
  await expect(page.getByTestId("track-tab-consistency")).toBeVisible({ timeout: 30_000 });
  await expect(viewLink(page, "Coaching")).toHaveCount(0);
});

async function findDebriefSession(request: APIRequestContext) {
  for (const { gameId, prefix } of SEEDED_GAME_CASES) {
    const lapsResponse = await request.get(`/api/laps?gameId=${gameId}`);
    expect(lapsResponse.ok()).toBe(true);
    const laps = (await lapsResponse.json()) as LapMeta[];
    for (const sessionId of new Set(laps.filter((lap) => lap.isValid).map((lap) => lap.sessionId))) {
      const reviewResponse = await request.get(`/api/laps/review?gameId=${gameId}&sessionId=${sessionId}&limit=5`);
      if (((await reviewResponse.json()) as LapMeta[]).length === 0) continue;
      const recapResponse = await request.get(`/api/sessions/${sessionId}/recap?gameId=${gameId}`);
      expect(recapResponse.ok()).toBe(true);
      const recap = (await recapResponse.json()) as SessionRecap;
      if (recap.bestLapId != null && recap.sectors) return { prefix, recap };
    }
  }
  throw new Error("Seed needs a reviewable session with sectors");
}

const debriefInsight = (id: string, severity: string, timeLossS?: number) => ({
  id, category: "driving", severity, label: `Finding ${id}`, detail: `Evidence ${id}`, frameIndices: [40], occurrencePackets: [40], timeLossS,
});

test("Session Debrief is the landing view and matches the recorded session", async ({ page, request }, testInfo) => {
  const { prefix, recap } = await findDebriefSession(request);
  const browserErrors = collectBrowserErrors(page);
  await page.route("**/api/laps/*/insights", (route) => route.fulfill({
    json: { insights: [debriefInsight("note", "info"), debriefInsight("fault", "critical"), debriefInsight("small", "warning", 0.07), debriefInsight("large", "info", 0.18), debriefInsight("fourth", "warning")] },
  }));
  await page.goto(`/${prefix}/sessions/${recap.sessionId}/analyse`, { waitUntil: "domcontentloaded" });
  const debrief = page.getByTestId("session-debrief");
  const minutes = Math.floor(recap.bestLapSec! / 60);
  await expect(debrief.getByTestId("debrief-best-lap")).toHaveText(`${minutes}:${(recap.bestLapSec! - minutes * 60).toFixed(3).padStart(6, "0")}`, { timeout: 30_000 });
  await expect(debrief.getByText(`${recap.lapsValid}/${recap.lapsTotal}`, { exact: true })).toBeVisible();
  await expect(debrief.getByTestId("debrief-track-map")).toBeVisible();
  const priorities = debrief.getByTestId("debrief-priorities").getByRole("listitem");
  await expect(priorities).toHaveCount(3);
  await expect(priorities.nth(0)).toContainText("Finding large");
  await expect(priorities.nth(1)).toContainText("Finding small");
  await expect(priorities.nth(2)).toContainText("Finding fault");
  await page.screenshot({ path: testInfo.outputPath("debrief-desktop.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(priorities.first()).toBeVisible();
  expect(await debrief.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath("debrief-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  await debrief.getByRole("link", { name: "View lap: Finding large", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${recap.sessionId}/replay/${recap.bestLapId}\\?.*cursor=40`));
  await page.goBack();
  const lap = recap.sparkline.find((entry) => entry.lapId === recap.bestLapId)!;
  await debrief.getByRole("link", { name: new RegExp(`^Open Lap ${lap.lapNumber}, `) }).first().click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${recap.sessionId}/replay/${recap.bestLapId}(?:\\?|$)`));
  expect(browserErrors.errors).toEqual([]);
});

test("Session Debrief states missing data plainly and keeps failures to their section", async ({ page, request }) => {
  const { prefix, recap } = await findDebriefSession(request);
  let insightsFail = true;
  let recapFail = false;
  await page.route("**/api/laps/*/insights", (route) => insightsFail ? route.fulfill({ status: 500, json: { error: "boom" } }) : route.fulfill({ json: { insights: [] } }));
  await page.route("**/api/sessions/*/recap?**", (route) => recapFail
    ? route.fulfill({ status: 500, json: { error: "boom" } })
    : route.fulfill({ json: { ...recap, lapsValid: 1, consistency: null, theoretical: null, sectors: null, sectorStarts: null } }));
  const path = `/${prefix}/sessions/${recap.sessionId}/analyse`;
  await page.goto(path, { waitUntil: "domcontentloaded" });
  const debrief = page.getByTestId("session-debrief");
  await expect(debrief.getByText("Needs 3 valid laps", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(debrief.getByRole("region", { name: "Where time went" })).toHaveCount(0);
  const workOnNext = debrief.getByRole("region", { name: "Work on next" });
  await expect(workOnNext.getByRole("alert")).toContainText("Could not load this section.", { timeout: 30_000 });
  await expect(debrief.getByTestId("debrief-best-lap")).toBeVisible();

  insightsFail = false;
  await workOnNext.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(workOnNext).toContainText("No clear issues found on your best lap.");
  await workOnNext.getByRole("link", { name: "Compare laps in Analyse", exact: true }).click();
  await expect(page).toHaveURL(/\/analyse\/track(?:\?|$)/);

  recapFail = true;
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(debrief.getByRole("alert")).toContainText("Could not load this section.", { timeout: 30_000 });
  await expect(page.getByTestId("stint-analysis")).toBeVisible();
});

test("Session Analyse views are deep-linkable routes that keep the lap selection", async ({ page, request }) => {
  const { prefix, recap } = await findDebriefSession(request);
  const base = `/${prefix}/sessions/${recap.sessionId}/analyse`;
  for (const [path, name] of [["overview", "Overview"], ["issues", "Issues"], ["track", "Analyse"]] as const) {
    await page.goto(`${base}/${path}`, { waitUntil: "domcontentloaded" });
    await expect(viewLink(page, name)).toHaveAttribute("aria-current", "page", { timeout: 30_000 });
    await expect.poll(() => new URL(page.url()).searchParams.has("laps")).toBe(true);
    expect(new URL(page.url()).pathname).toBe(`${base}/${path}`);
  }
  const selection = new URL(page.url()).searchParams.get("laps");
  await viewLink(page, "Debrief").click();
  await expect(page.getByTestId("session-debrief")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(base);
  expect(new URL(page.url()).searchParams.get("laps")).toBe(selection);
  await page.goBack();
  await expect(viewLink(page, "Analyse")).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "← Session", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${prefix}/sessions(?:\\?|$)`));
});

import { expect, test, type Page } from "@playwright/test";
import Database from "libsql";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { makeLmuOpponentCapture } from "../../../game-lmu/src/test-support/opponents";
import { collectBrowserErrors } from "../../../../playwright/tests/support/browser-errors"
import { lapsFor, sessionRows, sessionsFor } from "../../../../playwright/tests/support/session-fixtures";
import { restoreSeededDatabase } from "../../../../playwright/support/server/seeded-database";
import {
  readSeededLmuPlayerIdentity,
  seedLmuOpponentColdLoadData,
  startOpponentColdLoadServer,
  type OpponentColdLoadServer,
  type SeededLmuOpponentIdentity,
} from "../../../game-lmu/test/support/opponent-cold-load-server";

interface TrackLapFixture {
  olderReadyLapId: number;
  queuedLapId: number;
}

function seedAccTrackLapReadiness(dataDir: string): TrackLapFixture {
  const database = new Database(join(dataDir, "app.db"));
  try {
    const readySessionId = Number(database.prepare(
      "INSERT INTO sessions(car_id,track_id,game_id,session_type) VALUES(?,?,?,?)",
    ).run("fixture-car", "20", "acc", "practice").lastInsertRowid);
    const insertLap = database.prepare(
      "INSERT INTO laps(session_id,lap_number,lap_time,is_valid,pi) VALUES(?,?,?,1,0)",
    );
    let olderReadyLapId = 0;
    for (let lapNumber = 1; lapNumber <= 201; lapNumber += 1) {
      const result = insertLap.run(readySessionId, lapNumber, 80 + lapNumber / 100);
      if (lapNumber === 1) olderReadyLapId = Number(result.lastInsertRowid);
    }

    const queuedSessionId = Number(database.prepare(
      "INSERT INTO sessions(car_id,track_id,game_id,session_type,raw_file) VALUES(?,?,?,?,?)",
    ).run("fixture-car", "20", "acc", "practice", join(dataDir, "queued-track-capture.bin")).lastInsertRowid);
    const queuedLapId = Number(insertLap.run(queuedSessionId, 1, 90).lastInsertRowid);
    database.prepare(`
      INSERT INTO session_capture_split_jobs(
        session_id,job_id,pending_source_revision,source_path,status,error_message
      ) VALUES(?,?,?,?, 'queued', NULL)
    `).run(
      queuedSessionId,
      crypto.randomUUID(),
      "queued-track-fixture-v1",
      join(dataDir, "queued-track-capture.bin"),
    );
    return { olderReadyLapId, queuedLapId };
  } finally {
    database.close();
  }
}



test("sessions sort laps and compare selected seeded laps", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const sessions = await sessionsFor(request, "fm-2023");
  const laps = await lapsFor(request, "fm-2023");
  const targetSessionIndex = sessions.findIndex((session) => laps.filter((lap) => lap.sessionId === session.id && lap.isValid).length >= 2);
  expect(targetSessionIndex, "seeded session with two valid laps").toBeGreaterThanOrEqual(0);
  expect(targetSessionIndex, "two-lap seeded session must be on first page").toBeLessThan(25);
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  const first = (await sessionRows(page)).nth(targetSessionIndex);
  await first.click();
  const lapTable = page.locator("[data-slot='table-container'] table").last();
  await expect(lapTable.getByRole("columnheader", { name: "Time" })).toBeVisible();
  await expect(lapTable.getByRole("button", { name: "Replay", exact: true }).first()).toBeVisible();
  await expect(lapTable.getByRole("columnheader", { name: /^S\d+$/ }).first()).toBeVisible();
  await expect(lapTable.getByRole("button", { name: /Add note/ }).first()).toBeVisible();
  const lapSort = lapTable.getByRole("columnheader", { name: /Lap/ }).getByRole("button");
  const previousOrder = await lapTable.locator("tr").filter({ has: page.getByRole("button", { name: "Replay", exact: true }) }).allTextContents();
  await lapSort.focus();
  await page.keyboard.press("Enter");
  await expect(lapSort.locator("..")).toHaveAttribute("aria-sort", /ascending|descending/);
  const nextOrder = await lapTable.locator("tr").filter({ has: page.getByRole("button", { name: "Replay", exact: true }) }).allTextContents();
  expect(nextOrder).not.toEqual(previousOrder);
  const lapRows = page.locator("tbody tbody tr").filter({ has: page.getByRole("button", { name: "Replay", exact: true }) });
  await expect(lapRows.nth(0)).toBeVisible();
  await expect(lapRows.nth(1)).toBeVisible();
  await lapRows.nth(0).getByRole("checkbox").check();
  await lapRows.nth(1).getByRole("checkbox").check();
  await page.getByRole("button", { name: "Compare 2 laps", exact: true }).click();
  await expect(page).toHaveURL(/\/fm23\/compare\?/);
  expect(browserErrors.errors).toEqual([]);
});

test("replaying an available seeded lap opens analysis and AI panel", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const sessions = await sessionsFor(request, "fm-2023");
  const laps = await lapsFor(request, "fm-2023");
  const replayTarget = sessions.slice(0, 25).flatMap((session, sessionIndex) => {
    const visibleLaps = laps
      .filter((lap) => lap.sessionId === session.id)
      .sort((left, right) => right.lapNumber - left.lapNumber)
      .slice(0, 15);
    const lapIndex = visibleLaps.findIndex((lap) => lap.isValid && lap.telemetryAvailable && (lap.rawFrameCount ?? 0) > 0);
    return lapIndex < 0 ? [] : [{ sessionIndex, lapIndex, lap: visibleLaps[lapIndex]! }];
  })[0];
  expect(replayTarget, "visible seeded lap with available telemetry").toBeDefined();
  if (!replayTarget) throw new Error("No visible seeded lap with available telemetry");

  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  await (await sessionRows(page)).nth(replayTarget.sessionIndex).click();
  await page
    .locator("tbody tbody tr")
    .filter({ has: page.getByRole("button", { name: "Replay", exact: true }) })
    .nth(replayTarget.lapIndex)
    .getByRole("button", { name: "Replay", exact: true })
    .click();
  await expect(page).toHaveURL(`/fm23/sessions/${replayTarget.lap.sessionId}/replay/${replayTarget.lap.id}`);
  await expect(page.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "AI Analysis", exact: true }).click();
  await expect(page.getByText("AI not set up", { exact: true })).toBeVisible();
  expect(browserErrors.errors).toEqual([]);
});

interface OpponentColdLoadEnv {
  server: OpponentColdLoadServer;
  seededIdentity: SeededLmuOpponentIdentity;
  trackFixture: TrackLapFixture;
}

// Seeding and booting the server are fixture cost, not test behaviour: a worker fixture has its own timeout and stays out of the test's timing.
const opponentColdLoadTest = test.extend<object, { coldLoad: OpponentColdLoadEnv }>({
  // Playwright requires the first fixture argument to be a destructuring pattern, even with no dependencies.
  // eslint-disable-next-line no-empty-pattern
  coldLoad: [async ({}, use) => {
    const dataDir = await mkdtemp(join(tmpdir(), "raceiq-test-data-e9-opponent-"));
    let server: OpponentColdLoadServer | undefined;
    try {
      // CI pre-seeds one database (same LMU capture as the cold-load seed) and copies it per run; only seed from scratch when that artifact is absent.
      const preSeeded = process.env.PW_SEEDED_DATABASE;
      if (preSeeded) {
        const repoDir = resolve(__dirname, "../../../..");
        restoreSeededDatabase(repoDir, dataDir, preSeeded);
        // The CI seed artifact carries only the database and captures; mark onboarding complete as the full seed does.
        writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ onboardingComplete: true }));
      }
      else await seedLmuOpponentColdLoadData(dataDir);
      const seededIdentity = readSeededLmuPlayerIdentity(dataDir);
      const trackFixture = seedAccTrackLapReadiness(dataDir);
      server = await startOpponentColdLoadServer({ dataDir });
      await server.reconcile();
      await use({ server, seededIdentity, trackFixture });
    } finally {
      try {
        await server?.stop();
      } finally {
        await rm(dataDir, { recursive: true, force: true });
      }
    }
  }, { scope: "worker", timeout: 10 * 60 * 1000 }],
});

opponentColdLoadTest("[E9] session and lap opening stays blocked through queued, processing, failure, and recovery", async ({ page, request, coldLoad }) => {
  test.setTimeout(15 * 60 * 1000);
  const browserErrors = collectBrowserErrors(page);
  const { server, seededIdentity, trackFixture } = coldLoad;
  let listPage: Page | undefined;
  try {
    const baseURL = server.baseURL;
    const appOrigin = new URL(baseURL).origin;
    const routeListRequests: string[] = [];
    const listPageRequests: string[] = [];
    const heavyReads: string[] = [];
    const isMetadataList = (url: URL) =>
      url.origin === appOrigin &&
      url.searchParams.get("gameId") === "lmu" &&
      (url.pathname === "/api/sessions" || url.pathname === "/api/laps");
    const isHeavyLapRead = (url: URL) =>
      url.origin === appOrigin &&
      /^\/api\/laps\/(?:aligned-telemetry|compare-line-spread|\d+\/(?:semantic-telemetry|insights|opponent-comparison|opponent-semantic-telemetry))$/.test(url.pathname);
    page.on("request", (browserRequest) => {
      const url = new URL(browserRequest.url());
      if (browserRequest.method() === "GET" && isMetadataList(url)) routeListRequests.push(url.pathname);
      if (isHeavyLapRead(url)) heavyReads.push(url.pathname);
    });

    const latestAccLapsResponse = await request.get(`${baseURL}/api/laps?gameId=acc`);
    expect(latestAccLapsResponse.ok(), "ACC latest-200 lap metadata").toBe(true);
    const latestAccLaps = await latestAccLapsResponse.json() as { id: number }[];
    expect(latestAccLaps).toHaveLength(200);
    expect(latestAccLaps.some((lap) => lap.id === trackFixture.olderReadyLapId)).toBe(false);
    const trackLapsResponse = await request.get(`${baseURL}/api/tracks/20/all-laps?gameId=acc`);
    expect(trackLapsResponse.ok(), "real track all-laps metadata").toBe(true);
    const trackLaps = await trackLapsResponse.json() as {
      lapId: number;
      processing: { state: string; stage: string | null; error: string | null };
    }[];
    expect(trackLaps).toHaveLength(202);
    expect(trackLaps.find((lap) => lap.lapId === trackFixture.olderReadyLapId)?.processing)
      .toEqual({ state: "ready", stage: null, error: null });
    expect(trackLaps.find((lap) => lap.lapId === trackFixture.queuedLapId)?.processing)
      .toEqual({ state: "queued", stage: "capture", error: null });
    await page.goto(`${baseURL}/acc/tracks/20/laps`, { waitUntil: "domcontentloaded" });
    const classificationNotice = page.getByRole("dialog", { name: "Historical lap classification" });
    // The notice mounts after settings load, so a single isVisible() check races it: retry until it is gone.
    await expect(async () => {
      if (await classificationNotice.isVisible()) {
        await classificationNotice.getByRole("button", { name: "Close", exact: true }).click();
      }
      await expect(classificationNotice).toBeHidden({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    const olderReadyTrackRow = page.getByTestId(`track-lap-${trackFixture.olderReadyLapId}`);
    const queuedTrackRow = page.getByTestId(`track-lap-${trackFixture.queuedLapId}`);
    await expect(olderReadyTrackRow).toHaveAttribute("aria-busy", "false");
    await expect(olderReadyTrackRow.getByRole("button", { name: "Replay", exact: true })).toBeEnabled();
    await expect(queuedTrackRow).toHaveAttribute("aria-busy", "true");
    await expect(queuedTrackRow.getByText("Queued for processing…", { exact: true })).toBeVisible();
    await expect(queuedTrackRow.getByRole("button", { name: "Replay", exact: true })).toBeDisabled();
    await olderReadyTrackRow.getByRole("checkbox").check();
    await queuedTrackRow.getByRole("checkbox").check();
    await expect(page.getByRole("button", { name: /^Compare$/i }).last()).toBeDisabled();

    const captureIdentity = `opening-gates-${crypto.randomUUID()}`;
    await server.holdAt("source-discovery-complete");
    const importCapture = () => request.post(`${baseURL}/api/laps/import`, {
      timeout: 120_000,
      multipart: {
        file: {
          name: `${captureIdentity}.bin.gz`,
          mimeType: "application/octet-stream",
          buffer: makeLmuOpponentCapture({ identity: captureIdentity }),
        },
        ownership: "mine",
      },
    });
    let importResponse = await importCapture();
    // A pre-seeded database leaves startup storage maintenance running; imports are rejected until it idles.
    for (let attempt = 0; attempt < 240 && !importResponse.ok() && (await importResponse.text()).includes("Recording storage operation is active"); attempt++) {
      await page.waitForTimeout(500);
      importResponse = await importCapture();
    }
    expect(importResponse.ok(), `controlled LMU import: ${await importResponse.text()}`).toBe(true);
    const imported = await importResponse.json() as { laps?: { lapId: number; sessionId: number }[] };
    const importedLaps = imported.laps ?? [];
    expect(importedLaps.length, "controlled capture provides comparison laps").toBeGreaterThanOrEqual(2);
    const sessionIds = [...new Set(importedLaps.map((lap) => lap.sessionId))];
    expect(sessionIds).toHaveLength(1);
    const sessionId = sessionIds[0]!;
    const lapId = importedLaps[0]!.lapId;
    const comparisonLapId = importedLaps[1]!.lapId;
    const sourcePath = await server.getLmuOpponentSessionSourcePath(sessionId);
    expect(sourcePath, "controlled import retains its capture source").not.toBeNull();
    if (!sourcePath) throw new Error("Controlled LMU import has no capture source");
    await server.holdAt("admission-granted", { sourcePath });
    await server.holdAt("before-publication-fence", { sourcePath });
    await server.holdAt("source-discovery-complete", { sourcePath });
    const analysisPath = `/lmu/sessions/${sessionId}/analyse`;
    const replayPath = `/lmu/sessions/${sessionId}/replay/${lapId}`;
    const comparisonPath = `/lmu/compare?lapA=${lapId}&lapB=${comparisonLapId}`;

    const getSessions = async () => {
      const response = await request.get(`${baseURL}/api/sessions?gameId=lmu`);
      expect(response.ok(), "LMU session metadata").toBe(true);
      return await response.json() as SessionMeta[];
    };
    const getLaps = async () => {
      const response = await request.get(`${baseURL}/api/laps?gameId=lmu`);
      expect(response.ok(), "LMU lap metadata").toBe(true);
      return await response.json() as LapMeta[];
    };
    const queuedDiscovery = await server.waitForBarrier("source-discovery-complete", { sourcePath });
    expect(queuedDiscovery.sourcePath).toBe(sourcePath);
    await expect.poll(async () => (await getSessions()).find((session) => session.id === sessionId)?.processing.state, {
      timeout: 30_000,
      interval: 250,
    }).toBe("queued");
    await expect.poll(async () => (await getLaps()).find((lap) => lap.id === lapId)?.processing.state, {
      timeout: 30_000,
      interval: 250,
    }).toBe("queued");
    expect((await getSessions()).find((session) => session.id === seededIdentity.sessionId)?.processing.state)
      .toBe("ready");

    listPage = await page.context().newPage();
    const listBrowserErrors = collectBrowserErrors(listPage);
    listPage.on("request", (browserRequest) => {
      const url = new URL(browserRequest.url());
      if (browserRequest.method() === "GET" && isMetadataList(url)) listPageRequests.push(url.pathname);
      if (isHeavyLapRead(url)) heavyReads.push(url.pathname);
    });
    await listPage.goto(`${baseURL}/lmu/sessions`, { waitUntil: "domcontentloaded" });
    const queuedRows = sessionRows(listPage).filter({ has: listPage.getByText("Queued for processing…", { exact: true }) });
    await expect(queuedRows).toHaveCount(1);
    await expect(queuedRows.first()).toBeVisible();
    const queuedSessionRow = queuedRows.first();
    await expect(queuedSessionRow).toHaveAttribute("aria-disabled", "true");
    await expect(queuedSessionRow.getByRole("button", { name: "Analyse Session", exact: true })).toBeDisabled();
    await queuedSessionRow.dispatchEvent("click");
    await expect(queuedSessionRow).not.toHaveAttribute("data-state", "selected");


    let mainFrameNavigations = 0;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) mainFrameNavigations += 1;
    });
    const heavyReadsBefore = heavyReads.length;
    await page.goto(`${baseURL}${analysisPath}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Queued for processing…", { exact: true })).toBeVisible();
    await page.goto(`${baseURL}${replayPath}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Queued for processing…", { exact: true })).toBeVisible();
    await page.goto(`${baseURL}${comparisonPath}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Queued for processing…", { exact: true })).toBeVisible();
    await expect(page.getByText("Select two laps above to compare", { exact: true })).toHaveCount(0);
    expect(heavyReads.slice(heavyReadsBefore), "blocked routes do not start heavy lap reads").toEqual([]);
    await page.goto(`${baseURL}${analysisPath}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Queued for processing…", { exact: true })).toBeVisible();

    await listPage.bringToFront();
    const visibleListRequestCount = listPageRequests.length;
    await expect.poll(() => listPageRequests.length, { timeout: 4_000, interval: 100 })
      .toBeGreaterThan(visibleListRequestCount);
    await page.bringToFront();
    await listPage.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => listPage.evaluate(() => document.visibilityState)).toBe("hidden");
    const hiddenListRequestCount = listPageRequests.length;
    await listPage.waitForTimeout(2_300);
    expect(listPageRequests).toHaveLength(hiddenListRequestCount);
    await listPage.bringToFront();
    await listPage.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => listPageRequests.length, { timeout: 4_000, interval: 100 })
      .toBeGreaterThan(hiddenListRequestCount);
    await page.bringToFront();

    const routePollBaseline = routeListRequests.length;
    await expect.poll(() => routeListRequests.length, { timeout: 4_000, interval: 100 })
      .toBeGreaterThan(routePollBaseline);
    await page.goto(`${baseURL}/lmu/cars`, { waitUntil: "domcontentloaded" });
    const exitedRouteRequestCount = routeListRequests.length;
    await page.waitForTimeout(2_300);
    expect(routeListRequests).toHaveLength(exitedRouteRequestCount);
    await page.goto(`${baseURL}${analysisPath}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Queued for processing…", { exact: true })).toBeVisible();
    const transitionNavigationCount = mainFrameNavigations;

    await server.releaseHold("source-discovery-complete");
    const processingAdmission = await server.waitForBarrier("admission-granted", { sourcePath });
    expect(processingAdmission.sourcePath).toBe(sourcePath);
    await expect.poll(async () => (await getSessions()).find((session) => session.id === sessionId)?.processing.state, {
      timeout: 30_000,
      interval: 250,
    }).toBe("processing");
    await expect(page.getByText("Processing…", { exact: true })).toBeVisible();
    expect(mainFrameNavigations).toBe(transitionNavigationCount);
    await server.releaseBarrier(processingAdmission.id);
    const failedPublication = await server.waitForBarrier("before-publication-fence", { sourcePath });
    expect(failedPublication.sourcePath).toBe(sourcePath);
    await server.failBarrier(failedPublication.id);
    await expect.poll(async () => (await getSessions()).find((session) => session.id === sessionId)?.processing.state, {
      timeout: 30_000,
      interval: 250,
    }).toBe("failed");
    const failedMetadata = (await getSessions()).find((session) => session.id === sessionId);
    expect(failedMetadata?.processing.state).toBe("failed");
    const failedError = failedMetadata?.processing.state === "failed" ? failedMetadata.processing.error : "Failed processing error unavailable";
    await expect(page.getByRole("alert")).toContainText(`Processing failed: ${failedError}`);
    await expect(page.getByText("Processing…", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Refresh/ })).toBeVisible();

    await listPage.bringToFront();
    const failedRows = sessionRows(listPage).filter({ has: listPage.getByText(`Processing failed: ${failedError}`, { exact: true }) });
    await expect(failedRows).toHaveCount(1);
    const terminalListRequestCount = listPageRequests.length;
    await listPage.waitForTimeout(2_300);
    expect(listPageRequests).toHaveLength(terminalListRequestCount);
    await page.bringToFront();

    const recovery = server.reconcile();
    const admissionBarrier = await server.waitForBarrier("admission-granted", { sourcePath });
    await server.releaseBarrier(admissionBarrier.id);
    const publicationBarrier = await server.waitForBarrier("before-publication-fence", { sourcePath });
    await expect.poll(async () => (await getSessions()).find((session) => session.id === sessionId)?.processing.state, {
      timeout: 30_000,
      interval: 250,
    }).toBe("processing");
    // Failed states remain terminal until the user explicitly refreshes status.
    if (await classificationNotice.isVisible()) {
      await classificationNotice.getByRole("button", { name: "Close", exact: true }).click();
    }
    await page.getByRole("button", { name: "Refresh status", exact: true }).click();
    await expect(page.getByText("Processing…", { exact: true })).toBeVisible();
    await server.releaseBarrier(publicationBarrier.id);
    await recovery;
    await expect.poll(async () => (await getSessions()).find((session) => session.id === sessionId)?.processing.state, {
      timeout: 60_000,
      interval: 500,
    }).toBe("ready");
    await expect(page.getByText("Processing…", { exact: true })).toHaveCount(0);
    await expect(page.getByText("No valid laps are available for review.", { exact: true })).toBeVisible();
    expect(mainFrameNavigations).toBe(transitionNavigationCount);
    // Explicit comparison may inspect these invalid fixture laps; default review must not select them.
    await page.goto(`${baseURL}${comparisonPath}`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => heavyReads.filter((path) => path === "/api/laps/aligned-telemetry").length, {
      timeout: 30_000,
      interval: 250,
    }).toBeGreaterThan(0);

    await page.goto(`${baseURL}${replayPath}`, { waitUntil: "domcontentloaded" });
    const assignment = page.getByRole("dialog", { name: "Assign session car and track", exact: true });
    await expect(assignment).toBeVisible();
    const [carsResponse, tracksResponse] = await Promise.all([
      request.get(`${baseURL}/api/cars`, { headers: { "X-Game-Id": "lmu" } }),
      request.get(`${baseURL}/api/tracks?gameId=lmu`),
    ]);
    expect(carsResponse.ok()).toBe(true);
    expect(tracksResponse.ok()).toBe(true);
    const cars = await carsResponse.json() as { id: string; name: string }[];
    const tracks = await tracksResponse.json() as { id: string; name: string; variant?: string }[];
    const assignedCar = cars.find((car) => String(car.id) === seededIdentity.carId);
    const assignedTrack = tracks.find((track) => String(track.id) === seededIdentity.trackId);
    expect(assignedCar).toBeDefined();
    expect(assignedTrack).toBeDefined();
    await assignment.getByPlaceholder("Search cars", { exact: true }).fill(assignedCar!.name);
    await page.getByRole("option", { name: assignedCar!.name, exact: true }).click();
    await assignment.getByPlaceholder("Search tracks", { exact: true }).fill(assignedTrack!.name);
    const trackLabel = assignedTrack!.variant ? `${assignedTrack!.name} — ${assignedTrack!.variant}` : assignedTrack!.name;
    await page.getByRole("option", { name: trackLabel, exact: true }).click();
    await assignment.getByRole("button", { name: "Save", exact: true }).click();
    await expect(assignment).toBeHidden();
    const dataToggle = page.locator('[data-panel-toggle="replay-data-panel"]');
    await expect(dataToggle).toBeVisible();
    if (await dataToggle.getAttribute("aria-expanded") !== "true") await dataToggle.click();
    await expect(page.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => heavyReads.some((path) => path.endsWith("/semantic-telemetry")), {
      timeout: 30_000,
      interval: 250,
    }).toBe(true);
    expect(browserErrors.errors).toEqual([]);
    expect(listBrowserErrors.errors).toEqual([]);
  } finally {
    await listPage?.close();
  }
});

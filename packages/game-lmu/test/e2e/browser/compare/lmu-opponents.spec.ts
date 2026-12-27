import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";
import { readFileSync } from "node:fs";
import { realpath, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixturePath } from "../../../support/fixtures";
import deMessages from "@raceiq/client-platform/test-support/messages/de" with { type: "json" };
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { OpponentLapCatalog, OpponentSemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { startOpponentColdLoadServer, type OpponentColdLoadServer } from "../../../support/opponent-cold-load-server";
import { removeProcessDirectory } from "@raceiq/backend/test-support/process";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { useSessionsListView } from "@raceiq/e2e-support/support/session-fixtures";

test.beforeEach(({ context }) => useSessionsListView(context));

interface ImportedLap { lapId: number; sessionId: number }
interface ImportedCapture { laps?: ImportedLap[] }
interface Settings { recordLmuOpponents: boolean; language: string }
interface OpponentSummary {
  opponentLapId: string;
  lapNumber: number | null;
  className: string | null;
  coverage: "complete" | "partial";
  validity: "valid" | "invalid" | "unknown";
  mode: "timing-only" | "telemetry" | "unavailable";
  lapTime: { state: string; value: number | null };
  comparableSemanticIds: string[];
  reasons: string[];
}
interface OpponentCatalog { sourceRevision: string; opponentRetention: string; indexState: "waiting-finalization" | "queued" | "building" | "ready" | "failed" | "not-required"; laps: OpponentSummary[] }
async function selectRacingLineMode(line: Locator, mode: "off" | "track") {
  for (let step = 0; step < 4 && (await line.getAttribute("data-racing-line-mode")) !== mode; step++) await line.click();
  await expect(line).toHaveAttribute("data-racing-line-mode", mode);
}
async function waitForCatalogState(
  request: APIRequestContext,
  playerLapId: number,
  state: OpponentLapCatalog["indexState"],
  appURL?: string,
): Promise<OpponentLapCatalog> {
  let latest: OpponentLapCatalog | undefined;
  const url = appURL ? new URL(`/api/laps/${playerLapId}/opponent-laps`, appURL).toString() : `/api/laps/${playerLapId}/opponent-laps`;
  await expect.poll(async () => {
    const response = await request.get(url, { timeout: 60_000, headers: { "X-Game-Id": "lmu" } });
    if (!response.ok()) throw new Error(`opponent catalog request: ${response.status()} ${await response.text()}`);
    latest = await response.json() as OpponentLapCatalog;
    return latest.indexState;
  }, { timeout: 120_000, intervals: [250, 500] }).toBe(state);
  return latest!;
}

async function waitForReadyCatalog(request: APIRequestContext, playerLapId: number, appURL?: string): Promise<OpponentLapCatalog> {
  return waitForCatalogState(request, playerLapId, "ready", appURL);
}
interface ImportedFixture { lap: LapMeta; sessionId: number }

async function importFixture(request: APIRequestContext, identity: string, capture = makeLmuOpponentCapture({ identity })): Promise<ImportedFixture> {
  const response = await request.post("/api/laps/import", {
    timeout: 120_000,
    multipart: {
      file: { name: `lmu-opponents-${identity}.bin.gz`, mimeType: "application/octet-stream", buffer: capture },
      ownership: "mine",
    },
  });
  expect(response.ok(), `controlled LMU import: ${await response.text()}`).toBe(true);
  const imported = (await response.json()) as ImportedCapture;
  const rows = imported.laps ?? [];
  expect(rows.length).toBeGreaterThan(0);
  const sessionIds = [...new Set(rows.map((row) => row.sessionId))];
  expect(sessionIds).toHaveLength(1);
  const allLapsResponse = await request.get(`/api/laps?gameId=lmu&sessionId=${sessionIds[0]}`);
  expect(allLapsResponse.ok()).toBe(true);
  const laps = (await allLapsResponse.json()) as LapMeta[];
  const lap = laps.find((candidate) => candidate.id === rows[0]!.lapId);
  expect(lap).toBeDefined();
  return { lap: lap!, sessionId: sessionIds[0]! };
}

test("LMU Replay and Spectate color recorded energy on separate native scales", async ({ page, request, baseURL }) => {
  test.setTimeout(240_000);
  const identity = `energy-${crypto.randomUUID()}`;
  const fixture = await importFixture(request, identity, makeLmuOpponentCapture({
    identity, opponents: false,
    playerEnergy: { batteryChargeFraction: 0, stateOfCharge: 50, virtualEnergy: 0.875 },
  }));
  try {
    const sessionLapsResponse = await request.get(`/api/laps?gameId=lmu&sessionId=${fixture.sessionId}`);
    expect(sessionLapsResponse.ok()).toBe(true);
    const other = ((await sessionLapsResponse.json()) as LapMeta[]).find((candidate) => candidate.id !== fixture.lap.id);
    expect(other).toBeDefined();
    const [lap] = await Promise.all([
      waitForLmuLapReadyAt(request, baseURL!, fixture.lap.id, fixture.sessionId),
      waitForLmuLapReadyAt(request, baseURL!, other!.id, fixture.sessionId),
    ]);
    await page.addInitScript(() => localStorage.setItem("spectate-track-overview", "true"));
    const identityDialog = page.getByRole("dialog", { name: "Assign session car and track" });
    await page.addLocatorHandler(identityDialog, () => identityDialog.getByRole("button", { name: "Cancel", exact: true }).click());
    const query = new URLSearchParams({
      track: lap.trackId, carA: lap.carId, carB: other!.carId, lapA: String(lap.id), lapB: String(other!.id), view: "spectate",
    });
    const toolbar = page.getByRole("toolbar", { name: "Focus mode", exact: true });
    const canvas = page.locator("[data-spectate-scene] canvas").first();
    const overview = page.getByRole("region", { name: "Circuit overview", exact: true });
    for (const [url, sides] of [
      [`/lmu/sessions/${lap.sessionId}/replay/${lap.id}`, ["a"]],
      [`/lmu/compare?${query}`, ["a", "b"]],
    ] as const) {
      await page.goto(url);
      for (const [label, mode, color] of [
        ["Battery charge", "battery", "--telemetry-ers-mode-medium"],
        ["Battery state of charge", "state-of-charge", "--telemetry-ers-mode-hotlap"],
        ["Virtual energy", "virtual-energy", "--telemetry-ers-mode-overtake"],
      ]) {
        await toolbar.getByRole("button", { name: label, exact: true }).click();
        await expect(canvas).toHaveAttribute("data-focus-mode", mode, { timeout: 60_000 });
        for (const side of sides) {
          await expect(overview.locator(`[data-focus-lap="${side}"][data-focus-color="${color}"]`).first()).toBeVisible();
        }
      }
      await expect(toolbar.getByRole("button", { name: "ERS mode", exact: true })).toHaveCount(0);
    }
  } finally {
    await removeFixture(request, fixture.sessionId);
  }
});

function importOncePerDescribe(capturePath: string, label: string): () => ImportedFixture {
  let fixture: ImportedFixture | null = null;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(180_000);
    fixture = await importFixture(request, `${label}-${crypto.randomUUID()}`, readFileSync(fixturePath(capturePath)));
  });
  test.afterAll(async ({ request }) => {
    if (fixture) await removeFixture(request, fixture.sessionId);
    fixture = null;
  });
  return () => fixture!;
}

async function removeFixture(request: APIRequestContext, sessionId: number): Promise<void> {
  const response = await request.post("/api/sessions/bulk-delete", { data: { ids: [sessionId] } });
  expect(response.ok(), `remove isolated LMU fixture session ${sessionId}: ${await response.text()}`).toBe(true);
}
async function readLmuLapAt(request: APIRequestContext, appURL: string, lapId: number, sessionId?: number): Promise<LapMeta | undefined> {
  const response = await request.get(new URL(`/api/laps?gameId=lmu${sessionId === undefined ? "" : `&sessionId=${sessionId}`}`, appURL).toString(), { timeout: 60_000 });
  expect(response.ok(), `read LMU lap metadata: ${await response.text()}`).toBe(true);
  return ((await response.json()) as LapMeta[]).find((lap) => lap.id === lapId);
}

async function waitForLmuLapReadyAt(request: APIRequestContext, appURL: string, lapId: number, sessionId?: number): Promise<LapMeta> {
  let latest: LapMeta | undefined;
  await expect.poll(async () => {
    latest = await readLmuLapAt(request, appURL, lapId, sessionId);
    return latest?.processing.state ?? "missing";
  }, { timeout: 120_000, intervals: [250, 500] }).toBe("ready");
  return latest!;
}

async function startLiveOpponentCapture(
  cold: OpponentColdLoadServer,
  request: APIRequestContext,
  identity: string,
  opponents = true,
): Promise<{ sessionId: number; sourcePath: string; lap: LapMeta }> {
  await cold.startLmuOpponentCapture(identity, { opponents });
  await cold.feedLmuOpponentFrames();
  const capture = await cold.getLmuOpponentCaptureState();
  expect(capture.sessionId).not.toBeNull();
  expect(capture.lapIds.length).toBeGreaterThan(0);
  const sessionId = capture.sessionId!;
  const sourcePath = await cold.getLmuOpponentSessionSourcePath(sessionId);
  expect(sourcePath).toBeTruthy();
  const canonicalSourcePath = await realpath(sourcePath!);
  const lapId = capture.lapIds[0]!;
  let lap: LapMeta | undefined;
  await expect.poll(async () => {
    lap = await readLmuLapAt(request, cold.baseURL, lapId);
    return lap?.id ?? null;
  }, { timeout: 60_000, intervals: [250, 500, 1_000] }).toBe(lapId);
  return { sessionId, sourcePath: canonicalSourcePath, lap: lap! };
}

async function finalizeLiveOpponentCapture(cold: OpponentColdLoadServer): Promise<void> {
  await cold.holdAt("direct-capture:before-final-seal");
  const finalizing = cold.finalizeLmuOpponentCapture();
  const barrier = await cold.waitForBarrier("direct-capture:before-final-seal");
  await cold.releaseBarrier(barrier.id);
  await finalizing;
}

function compareUrlForLap(baseURL: string, lap: LapMeta): string {
  const url = new URL("/lmu/compare", baseURL);
  url.searchParams.set("track", lap.trackId);
  url.searchParams.set("carA", lap.carId);
  url.searchParams.set("lapA", String(lap.id));
  url.searchParams.set("reference", "opponent");
  return url.toString();
}

function disableOpponentActions(page: Page) {
  return Promise.all([
    expect(page.locator("#compare-opponent-driver")).toBeDisabled(),
    expect(page.locator("#compare-opponent-lap")).toBeDisabled(),
    expect(page.getByRole("button", { name: "Lap compare", exact: true })).toBeDisabled(),
    expect(page.locator("[data-opponent-replay]")).toHaveCount(0),
    expect(page.getByTestId("opponent-comparison")).toHaveCount(0),
  ]);
}


interface OpponentComparisonVariant { fixture: ImportedFixture; identity: string; catalog: OpponentCatalog; candidate: OpponentSummary }

async function importComparisonVariant(request: APIRequestContext, identity: string, cleanupSessionIds: number[]): Promise<OpponentComparisonVariant> {
  const fixture = await importFixture(request, identity);
  cleanupSessionIds.push(fixture.sessionId);
  const { lap } = fixture;
  const catalog = await waitForReadyCatalog(request, lap.id) as OpponentCatalog;
  expect(catalog.opponentRetention).toBe("retained");
  expect(catalog.laps.length).toBeGreaterThan(0);
  expect(catalog.laps.some((entry) => entry.validity === "unknown"), "uncertain native lap validity remains explicit").toBe(true);
  const candidate = catalog.laps.find((entry) => entry.mode === "telemetry" && entry.coverage === "complete");
  expect(candidate, "fixture should provide a complete source-backed opponent lap").toBeDefined();
  expect(lap.lapTime).toBeCloseTo(12, 0);
  expect(candidate!.lapTime).toMatchObject({ state: "ok", value: 18 });
  expect(candidate!.className).toBeTruthy();
  return { fixture, identity, catalog, candidate: candidate! };
}

async function selectRecordedOpponentLap(page: Page, { fixture: { lap }, catalog, candidate }: OpponentComparisonVariant): Promise<void> {
  const params = new URLSearchParams({ track: lap.trackId!, carA: lap.carId!, lapA: String(lap.id) });
  await page.goto(`/lmu/compare?${params}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("lap-compare-workspace")).toBeVisible();
  await page.getByRole("button", { name: "Opponents", exact: true }).click();
  const opponentSelect = page.getByRole("combobox", { name: "Recorded opponent lap" });
  await expect(opponentSelect).toBeEnabled({ timeout: 30_000 });
  await opponentSelect.click();
  await opponentSelect.press("Escape");
  expect(new URL(page.url()).searchParams.get("opponentLap"), "Escape cancels pending selection").toBeNull();
  const driverSelect = page.getByRole("combobox", { name: "Driver", exact: true });
  await driverSelect.fill("Controlled opponent");
  await driverSelect.press("ArrowDown");
  await driverSelect.press("Enter");
  await opponentSelect.fill(`Lap ${candidate.lapNumber} ·`);
  await opponentSelect.press("ArrowDown");
  await opponentSelect.press("Enter");
  expect(new URL(page.url()).searchParams.get("opponentLap"), "preview does not commit a reference").toBeNull();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(new URL(page.url()).searchParams.get("opponentLap"), "Cancel preserves committed reference").toBeNull();
  await driverSelect.fill("Controlled opponent");
  await driverSelect.press("ArrowDown");
  await driverSelect.press("Enter");
  await opponentSelect.fill(`Lap ${candidate.lapNumber} ·`);
  await opponentSelect.press("ArrowDown");
  await opponentSelect.press("Enter");
  await page.getByRole("button", { name: "Lap compare", exact: true }).click();
  await expect(page.getByTestId("opponent-comparison")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("opponent-comparison")).toContainText("Controlled opponent");
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
  await expect.poll(() => new URL(page.url()).searchParams.get("lapA")).toBe(String(lap.id));
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentRevision")).toBe(catalog.sourceRevision);
}

// Viewport-independent API and ZIP round-trip checks; run once for both comparison tests.
async function verifyOpponentApi(request: APIRequestContext, { fixture, identity, catalog, candidate }: OpponentComparisonVariant, cleanupSessionIds: number[]): Promise<void> {
  const { lap } = fixture;
  const [sourceResponse, comparisonResponse, exportResponse] = await Promise.all([
    request.get(`/api/laps/${lap.id}/opponent-laps/${candidate.opponentLapId}/semantic-telemetry?sourceRevision=${encodeURIComponent(catalog.sourceRevision)}`, { headers: { "X-Game-Id": "lmu" } }),
    request.post(`/api/laps/${lap.id}/opponent-comparison`, {
      timeout: 60_000,
      headers: { "X-Game-Id": "lmu" },
      data: { opponentLapId: candidate.opponentLapId, sourceRevision: catalog.sourceRevision, step: 1 },
    }),
    request.get(`/api/laps/export-zip?ids=${lap.id}&opponentLap=${encodeURIComponent(candidate.opponentLapId)}&opponentRevision=${encodeURIComponent(catalog.sourceRevision)}`, { timeout: 60_000, headers: { "X-Game-Id": "lmu" } }),
  ]);
  expect(sourceResponse.ok()).toBe(true);
  expect(await sourceResponse.json() as OpponentSemanticLapTelemetry).toBeTruthy();
  expect(comparisonResponse.ok()).toBe(true);
  const comparison = await comparisonResponse.json() as { traces: { semanticId: string; player: unknown[]; opponent: unknown[] }[]; opponent: OpponentSummary };
  expect(comparison.opponent.opponentLapId).toBe(candidate.opponentLapId);
  expect(comparison.traces.map((trace) => trace.semanticId)).toEqual(expect.arrayContaining(["motion.position-x", "motion.position-z"]));
  expect(comparison.traces.every((trace) => trace.player.length === trace.opponent.length)).toBe(true);
  expect(candidate.comparableSemanticIds).toContain("motion.speed");
  expect(candidate.comparableSemanticIds.some((semantic) => /throttle|brake|steering/i.test(semantic))).toBe(false);
  expect(exportResponse.ok(), "selected opponent export includes its full interval").toBe(true);
  const selectedZip = await exportResponse.body();
  expect(selectedZip.byteLength).toBeGreaterThan(0);
  const oldLapIds = new Set(((await (await request.get("/api/laps?gameId=lmu")).json()) as LapMeta[]).map((entry) => entry.id));
  const zipImport = await request.post("/api/laps/import-zip", {
    timeout: 120_000,
    multipart: { file: { name: `opponent-${identity}.zip`, mimeType: "application/zip", buffer: selectedZip }, ownership: "mine" },
  });
  expect(zipImport.ok(), `selected opponent ZIP import: ${await zipImport.text()}`).toBe(true);
  expect(((await zipImport.json()) as { imported: number }).imported).toBeGreaterThan(0);
  const afterZip = (await (await request.get("/api/laps?gameId=lmu")).json()) as LapMeta[];
  const restoredLaps = afterZip.filter((entry) => !oldLapIds.has(entry.id) && entry.trackId === lap.trackId);
  expect(restoredLaps.length).toBeGreaterThan(0);
  cleanupSessionIds.push(...new Set(restoredLaps.map((entry) => entry.sessionId).filter((id): id is number => id != null)));
  const restoredCatalog = await waitForReadyCatalog(request, restoredLaps[0]!.id);
  expect(restoredCatalog.opponentRetention).toBe("retained");
  expect(restoredCatalog.laps.some((entry) => entry.coverage === "complete" && entry.mode === "telemetry")).toBe(true);
}

async function exerciseOpponentComparison(
  page: Page,
  request: APIRequestContext,
  variant: OpponentComparisonVariant,
  cleanupSessionIds: number[],
): Promise<void> {
  test.setTimeout(180_000);
  const browserErrors = collectBrowserErrors(page);
  const { fixture, catalog, candidate, identity } = variant;
  const { lap } = fixture;
  const alignedRequests: string[] = [];
  page.on("request", (browserRequest) => {
    const path = new URL(browserRequest.url()).pathname;
    if (path.startsWith("/api/laps/") && (path.includes("aligned-telemetry") || path.endsWith("/compare"))) alignedRequests.push(`${browserRequest.method()} ${path}`);
  });
  await selectRecordedOpponentLap(page, variant);
  const downloadEvent = page.waitForEvent("download", { timeout: 60_000 });
  const exportRequest = page.waitForResponse((response) => response.url().includes("/api/laps/export-zip"), { timeout: 60_000 });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const uiExport = await exportRequest;
  expect(uiExport.ok()).toBe(true);
  expect(new URL(uiExport.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
  expect(new URL(uiExport.url()).searchParams.get("opponentRevision")).toBe(catalog.sourceRevision);
  expect(await (await downloadEvent).failure()).toBeNull();
  await expect(page.locator("[data-opponent-replay]")).toBeVisible();
  const clock = page.locator("[data-spectate-playback]");
  await expect(clock).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
  const canvas = page.locator("[data-spectate-scene] canvas").first();
  for (const side of ["a", "b"]) {
    await expect.poll(async () => Number(await canvas.getAttribute(`data-${side}-racing-line-segments`))).toBeGreaterThan(0);
  }
  await expect(canvas).toHaveAttribute("data-b-rendered-car-world-y", "0.36");
  await expect(canvas).toHaveAttribute("data-b-rendered-path-world-y", "0");
  const seek = page.getByRole("slider", { name: "Replay position" });
  await seek.press("Home");
  await seek.press("ArrowRight");
  await expect.poll(async () => Number(await clock.getAttribute("data-time"))).toBeGreaterThan(0);
  await expect.poll(async () => Number(await clock.getAttribute("data-a-distance"))).toBeGreaterThan(0);
  await expect.poll(async () => Number(await clock.getAttribute("data-b-distance"))).toBeGreaterThan(0);
  expect(alignedRequests, "opponent selection must not request player-only aligned comparison").toEqual([]);
  const persistedUrl = page.url();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("opponent-comparison")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("combobox", { name: "Driver", exact: true })).toHaveValue(/Controlled opponent/);
  await page.goBack();
  await expect.poll(() => page.url()).not.toBe(persistedUrl);
  await page.goForward();
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
  await expect(page.getByTestId("opponent-comparison")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "comparison fits viewport").toBe(true);
  await page.screenshot({ path: test.info().outputPath("opponent-comparison.png"), fullPage: true });
  const staleUrl = new URL(page.url());
  staleUrl.searchParams.set("opponentRevision", "stale-revision");
  await page.goto(staleUrl.toString(), { waitUntil: "domcontentloaded" });
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBeNull();
  await expect(page.locator("[data-opponent-replay]")).toHaveCount(0);
  await page.goto(persistedUrl, { waitUntil: "domcontentloaded" });
  await expect(page.locator("[data-opponent-replay]")).toBeVisible();
  await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
  const removed = await request.post("/api/storage/session-opponents", { data: { sessionIds: [fixture.sessionId] } });
  expect(removed.status()).toBe(202);
  await expect.poll(async () => (await (await request.get("/api/storage/session-opponents")).json()).status, { timeout: 60_000 }).toBe("success");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-opponent-state="removed"]')).toBeVisible();
  await expect(page.locator("[data-opponent-replay]")).toHaveCount(0);
  const playerReplay = await request.get(`/api/laps/${lap.id}/semantic-telemetry`, { timeout: 60_000, headers: { "X-Game-Id": "lmu" } });
  expect(playerReplay.ok(), "player replay remains readable after opponent removal").toBe(true);
  const strippedExport = await request.get(`/api/laps/export-zip?ids=${lap.id}`, { timeout: 60_000, headers: { "X-Game-Id": "lmu" } });
  expect(strippedExport.ok()).toBe(true);
  const strippedImport = await request.post("/api/laps/import-zip", {
    timeout: 120_000,
    multipart: { file: { name: `stripped-${identity}.zip`, mimeType: "application/zip", buffer: await strippedExport.body() }, ownership: "mine" },
  });
  expect(strippedImport.ok(), "stripped comparison ZIP reimports as player-only history").toBe(true);
  const stripped = await strippedImport.json() as { laps: ImportedLap[] };
  cleanupSessionIds.push(...new Set(stripped.laps.map((entry) => entry.sessionId)));
  expect(stripped.laps.length).toBeGreaterThan(0);
  const strippedCatalog = await request.get(`/api/laps/${stripped.laps[0]!.lapId}/opponent-laps`, { timeout: 60_000, headers: { "X-Game-Id": "lmu" } });
  expect(strippedCatalog.ok()).toBe(true);
  expect(await strippedCatalog.json()).toMatchObject({ opponentRetention: "removed", opponentAvailability: null, indexState: "not-required", laps: [] });
  expect(browserErrors.errors).toEqual([]);
}
async function findRecordedOpponent(request: APIRequestContext, fixture: ImportedFixture) {
  const playerLapsResponse = await request.get(`/api/laps?gameId=lmu&sessionId=${fixture.sessionId}`);
  expect(playerLapsResponse.ok()).toBe(true);
  const playerLaps = await playerLapsResponse.json() as LapMeta[];
  const recordedLap = playerLaps.find((entry) => entry.lapNumber === 3);
  expect(recordedLap, "recorded player lap 3 spans the circuit; initial lap 2 starts mid-lap").toBeDefined();
  const lap = recordedLap!;
  const catalog = await waitForReadyCatalog(request, lap.id) as OpponentLapCatalog & { sessions: { opponentSessionId: string; sessionKey: string; vehicleId: number; incarnation: number; driverName: string | null; lapIds: string[] }[] };
  expect(catalog.opponentRetention).toBe("retained");
  expect(catalog.sessions.length).toBeGreaterThan(0);
  expect(catalog.sessions.every((session) => session.driverName !== "A Cooper#3593"), "source player is excluded").toBe(true);
  expect(new Set(catalog.sessions.map((session) => session.opponentSessionId)).size).toBe(catalog.sessions.length);
  expect(catalog.sessions.every((session) => session.lapIds.every((id) => catalog.laps.some((entry) => entry.opponentLapId === id)))).toBe(true);
  const candidate = catalog.laps.find((entry) => entry.mode === "telemetry" && entry.coverage === "partial");
  expect(candidate, "sparse source-backed comparison remains partial").toBeDefined();
  expect(catalog.laps.some((entry) => entry.validity === "unknown")).toBe(true);
  const session = catalog.sessions.find((entry) => entry.lapIds.includes(candidate!.opponentLapId));
  expect(session?.driverName).toBe("Monsieur PTITRAIN");
  expect(session?.vehicleId).toBe(16);
  expect(session?.vehicleId).not.toBe(54);
  return { lap, catalog, candidate: candidate!, session: session! };
}

async function exerciseRealOpponentSessions(page: Page, request: APIRequestContext, fixture: ImportedFixture): Promise<void> {
  test.setTimeout(180_000);
  const browserErrors = collectBrowserErrors(page);
  const { lap, catalog, candidate, session } = await findRecordedOpponent(request, fixture);
  const repeated = await request.get(`/api/laps/${lap.id}/opponent-laps`, { timeout: 60_000, headers: { "X-Game-Id": "lmu" } });
  expect(repeated.ok()).toBe(true);
  expect((await repeated.json() as typeof catalog).sessions).toEqual(catalog.sessions);
  const semanticResponse = await request.get(`/api/laps/${lap.id}/opponent-laps/${candidate.opponentLapId}/semantic-telemetry?sourceRevision=${encodeURIComponent(catalog.sourceRevision)}`, { timeout: 60_000, headers: { "X-Game-Id": "lmu" } });
  expect(semanticResponse.ok(), await semanticResponse.text()).toBe(true);
  const semantic = await semanticResponse.json() as OpponentSemanticLapTelemetry;
  const nativeHeights = semantic.envelopes.map((frame) =>
    frame.values.find((value) => value.semanticId === "motion.position-y")?.value,
  ).filter((value): value is number => typeof value === "number");
  expect(nativeHeights.some((height) => height !== 0), "real source retains nonzero native elevation").toBe(true);
  expect(new Set(nativeHeights).size).toBeGreaterThan(1);
  expect(semantic.envelopes[0]?.receivedAt).toEqual({ domain: "wall-clock", milliseconds: 1792706591752 });
  expect(semantic.envelopes[0]?.values.find((value) => value.semanticId === "motion.position-x"))
    .toMatchObject({ state: "ok", value: -205.96434020996094 });
  expect(semantic.envelopes[1]?.values.find((value) => value.semanticId === "motion.position-x"))
    .toMatchObject({ state: "ok", value: -204.44955444335938 });
  expect(semantic.envelopes[0]?.values.find((value) => value.semanticId === "motion.speed")?.value).toBeCloseTo(66.98654314993927);
  expect(semantic.envelopes.every((value, index) => index === 0 || value.sequence > semantic.envelopes[index - 1]!.sequence)).toBe(true);
  expect(semantic.envelopes.some((value, index) => index > 0 && value.sequence > semantic.envelopes[index - 1]!.sequence + 1)).toBe(true);
  const comparison = await request.post(`/api/laps/${lap.id}/opponent-comparison`, {
    timeout: 60_000,
    headers: { "X-Game-Id": "lmu" },
    data: { opponentLapId: candidate.opponentLapId, sourceRevision: catalog.sourceRevision, step: 1 },
  });
  expect(comparison.ok(), await comparison.text()).toBe(true);
  const compared = await comparison.json() as { opponent: OpponentSummary; traces: { semanticId: string; player: unknown[]; opponent: unknown[] }[] };
  expect(compared.opponent.opponentLapId).toBe(candidate.opponentLapId);
  expect(compared.traces.map((trace) => trace.semanticId)).toEqual(expect.arrayContaining(["motion.position-x", "motion.position-z"]));
  await page.goto(`/lmu/sessions/${fixture.sessionId}/replay/${lap.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
  await expect(page.locator("[data-spectate-playback]")).toBeVisible();
  await expect(page.locator("[data-testid='opponent-lap-replay']")).toHaveCount(0);
  await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
  const sessionRow = page.locator("[data-session-row]").filter({ hasText: "Bahrain Outer Circuit" }).first();
  await expect(sessionRow).toBeVisible();
  const automaticCatalog = page.waitForResponse((response) => /\/api\/laps\/\d+\/opponent-laps$/.test(new URL(response.url()).pathname) && response.ok());
  await sessionRow.click();
  await expect(page.locator('[data-testid="opponent-sessions"]:visible')).toBeVisible();
  await expect(page.getByTestId("opponent-player-lap")).toHaveCount(0);
  await expect(page.getByText("Choose player lap", { exact: true })).toHaveCount(0);
  const referenceLapId = ((await (await automaticCatalog).json()) as OpponentLapCatalog).playerLapId;
  const opponent = page.locator('[data-testid="opponent-session"]:visible').filter({ hasText: session.driverName! }).first();
  await expect(opponent).toHaveAttribute("data-opponent-session-id", session.opponentSessionId);
  const expandOpponent = opponent.locator("[aria-controls]");
  await expect(expandOpponent).toHaveAttribute("aria-expanded", "false");
  await expect(opponent.getByTestId("opponent-lap")).toHaveCount(0);
  const fastest = catalog.laps
    .filter((item) => session.lapIds.includes(item.opponentLapId) && item.validity !== "invalid" && item.lapTime.state === "ok" && item.lapTime.value !== null && Number.isFinite(item.lapTime.value) && item.lapTime.value > 0)
    .sort((a, b) => a.lapTime.value! - b.lapTime.value!)[0];
  const formatTime = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(3).padStart(6, "0")}`;
  const formatSector = (seconds: number) => seconds < 60 ? seconds.toFixed(3) : formatTime(seconds);
  const standing = opponent.getByRole("row").first();
  await expect(standing.locator("[data-opponent-time]")).toHaveText(fastest ? formatTime(fastest.lapTime.value!) : "–");
  for (const sector of [1, 2, 3]) {
    const duration = fastest?.sectors.find((item) => item.semanticId === `timing.sector.last-lap.s${sector}`)?.duration;
    await expect(standing.locator(`[data-opponent-sector="${sector}"]`)).toHaveText(duration?.state === "ok" && duration.value !== null && duration.value > 0 ? formatSector(duration.value) : "–");
  }
  await expandOpponent.click();
  await expect(expandOpponent).toHaveAttribute("aria-expanded", "true");
  await expect(opponent.getByTestId("opponent-lap")).toHaveCount(session.lapIds.length);
  await expandOpponent.click();
  await expect(opponent.getByTestId("opponent-lap")).toHaveCount(0);
  await expandOpponent.focus();
  await page.keyboard.press("Enter");
  await expect(expandOpponent).toHaveAttribute("aria-expanded", "true");
  const opponentLap = opponent.locator(`[data-testid="opponent-lap"][data-opponent-lap-id="${candidate.opponentLapId}"]`);
  await expect(opponentLap).toBeVisible();
  await expect(opponentLap).toContainText("Partial lap coverage");
  await page.screenshot({ path: test.info().outputPath("recorded-opponent-sessions.png"), fullPage: true });
  const replayRequests: string[] = [];
  page.on("request", (requestEvent) => replayRequests.push(requestEvent.url()));
  await opponentLap.getByRole("button", { name: /Replay/i }).click();
  await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready", { timeout: 60_000 });
  const replayHeight = await page.getByTestId("opponent-lap-replay").evaluate((element) => ({
    actual: element.getBoundingClientRect().height,
    available: element.parentElement!.getBoundingClientRect().height,
  }));
  expect(Math.abs(replayHeight.actual - replayHeight.available)).toBeLessThanOrEqual(1);
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/lmu/sessions/${fixture.sessionId}/replay/${referenceLapId}`);
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
  const replay = page.locator("[data-spectate-playback]");
  const replayCanvas = page.locator("[data-spectate-scene] canvas").first();
  await expect(replayCanvas).toHaveAttribute("data-side-a-state", "ready");
  await expect(replayCanvas).toHaveAttribute("data-a-rendered-car-world-y", "0.36");
  await expect(replayCanvas).toHaveAttribute("data-a-rendered-path-world-y", "0");
  await expect.poll(async () =>
    (await replayCanvas.getAttribute("data-a-marker-visible")) === "true" ||
    (await replayCanvas.getAttribute("data-a-car-visible")) === "true"
  ).toBe(true);
  const initialPositionX = Number(semantic.envelopes[0]!.values.find((value) => value.semanticId === "motion.position-x")!.value);
  await expect.poll(async () => Number(await replayCanvas.getAttribute("data-a-x"))).toBeCloseTo(initialPositionX, 3);
  const inputs = page.locator("section").filter({ has: page.locator('[data-pedal="inputs.brake"]') });
  const speedGauge = inputs.locator('svg[role="img"]').first();
  await expect(speedGauge).toBeVisible();
  await expect(inputs.locator('[data-pedal="inputs.brake"]')).toHaveAttribute("aria-label", /—/);
  await expect(page.locator('[data-panel-toggle$="time-loss-panel"]')).toHaveCount(0);
  const telemetryToggle = page.locator('[data-panel-toggle="replay-telemetry-panel"]');
  if ((await telemetryToggle.getAttribute("aria-expanded")) !== "true") await telemetryToggle.click();
  await page.getByRole("tab", { name: "Dynamics", exact: true }).click();
  const speedChannel = page.locator('[data-channel-id="motion.speed"]');
  await expect(speedChannel).toBeVisible();
  await expect(speedChannel).toHaveAttribute("data-center-time", "0");
  const speedUnitText = await speedChannel.innerText();
  const speedFactor = speedUnitText.includes("km/h") ? 3.6 : 2.23694;
  const scrub = page.getByRole("slider", { name: "Replay position" });
  const initialSpeed = Number(semantic.envelopes[0]!.values.find((value) => value.semanticId === "motion.speed")!.value);
  const speedValue = speedChannel.locator("canvas[data-current-a]");
  await expect.poll(async () => Number(await speedValue.getAttribute("data-current-a"))).toBeCloseTo(initialSpeed * speedFactor, 2);
  const play = replay.getByRole("button", { name: /^(Play|Pause) replay$/ });
  await play.click();
  await expect(replay).toHaveAttribute("data-playing", "true");
  await expect.poll(async () => Number(await replay.getAttribute("data-time"))).toBeGreaterThan(0.4);
  const replayRacingLineSwitch = page.locator("[data-racing-line-mode]");
  await expect(replayRacingLineSwitch).toHaveAttribute("data-racing-line-mode", "track");
  await expect.poll(async () => Number(await replayCanvas.getAttribute("data-a-estimated-racing-line-segments"))).toBeGreaterThan(0);
  await expect.poll(async () => await replayCanvas.getAttribute("data-a-estimated-racing-line-visible")).toBe("true");
  await play.click();
  await expect(replay).toHaveAttribute("data-playing", "false");
  const gapIndex = semantic.envelopes.findIndex((frame, index) =>
    index > 0 && frame.sequence > semantic.envelopes[index - 1]!.sequence + 1);
  const beforeGap = semantic.envelopes[gapIndex - 1]!;
  const afterGap = semantic.envelopes[gapIndex]!;
  const gapTime = (beforeGap.observedAt.milliseconds + afterGap.observedAt.milliseconds -
    2 * semantic.envelopes[0]!.observedAt.milliseconds) / 2000;
  await scrub.evaluate((element, time) => {
    const input = element as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(time));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, gapTime);
  await expect.poll(async () => Number(await replay.getAttribute("data-time"))).toBeCloseTo(gapTime, 3);
  await expect(replayCanvas).toHaveAttribute("data-side-a-state", "pose-unavailable");
  await expect(replayCanvas).toHaveAttribute("data-a-x", "");
  await expect(speedValue).toHaveAttribute("data-current-a", "—");
  const nativeFrame = semantic.envelopes[7]!;
  const nativeTime = (nativeFrame.observedAt.milliseconds - semantic.envelopes[0]!.observedAt.milliseconds) / 1000;
  await scrub.evaluate((element, time) => {
    const input = element as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(time));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, nativeTime);
  await expect.poll(async () => Number(await replay.getAttribute("data-time"))).toBeCloseTo(nativeTime, 3);
  await expect.poll(async () =>
    (await replayCanvas.getAttribute("data-a-marker-visible")) === "true" ||
    (await replayCanvas.getAttribute("data-a-car-visible")) === "true"
  ).toBe(true);
  const nativeSpeed = Number(nativeFrame.values.find((value) => value.semanticId === "motion.speed")!.value);
  const nativeX = Number(nativeFrame.values.find((value) => value.semanticId === "motion.position-x")!.value);
  await expect.poll(async () => Number(await speedValue.getAttribute("data-current-a"))).toBeCloseTo(nativeSpeed * speedFactor, 2);
  await expect.poll(async () => Number(await replayCanvas.getAttribute("data-a-x"))).toBeCloseTo(nativeX, 3);
  await expect(replayCanvas).toHaveAttribute("data-side-a-state", "ready");
  const duration = Number(await replay.getAttribute("data-duration"));
  expect(duration).toBeGreaterThan(0);
  await scrub.focus();
  await scrub.press("End");
  await expect.poll(async () => Number(await replay.getAttribute("data-time"))).toBeCloseTo(duration, 1);
  const endSpeed = Number(semantic.envelopes.at(-1)!.values.find((value) => value.semanticId === "motion.speed")!.value);
  const endPositionX = Number(semantic.envelopes.at(-1)!.values.find((value) => value.semanticId === "motion.position-x")!.value);
  await expect.poll(async () => Number(await speedValue.getAttribute("data-current-a"))).toBeCloseTo(endSpeed * speedFactor, 2);
  await expect.poll(async () => Number(await replayCanvas.getAttribute("data-a-x"))).toBeCloseTo(endPositionX, 3);
  await expect.poll(async () => replayRequests.some((url) => url.includes(`/api/laps/${referenceLapId}/opponent-laps/${candidate.opponentLapId}/semantic-telemetry`))).toBe(true);
  await expect.poll(async () => replayRequests.some((url) => url.includes(`/api/laps/${referenceLapId}/semantic-telemetry`))).toBe(false);
  await expect.poll(async () => replayRequests.some((url) => url.includes("/opponent-comparison"))).toBe(false);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready", { timeout: 60_000 });
  await expect(page.locator("[data-spectate-playback]")).toHaveAttribute("data-a-time", "0");
  await expect.poll(async () => replayRequests.some((url) => url.includes(`/api/laps/${referenceLapId}/opponent-laps/${candidate.opponentLapId}/semantic-telemetry`))).toBe(true);
  const staleReplayUrl = new URL(page.url());
  staleReplayUrl.searchParams.set("opponentRevision", "stale-revision");
  await page.goto(staleReplayUrl.toString(), { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-opponent-state="source-changed"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-spectate-playback]")).toHaveCount(0);
  await page.goBack({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready", { timeout: 60_000 });
  await page.goBack({ waitUntil: "domcontentloaded" });
  const opponentSessions = page.locator('[data-testid="opponent-sessions"]:visible');
  if (!(await opponentSessions.isVisible())) await sessionRow.click();
  await expect(expandOpponent).toHaveAttribute("aria-expanded", "true");
  await expect(opponentSessions).toBeVisible();
  if (await expandOpponent.getAttribute("aria-expanded") === "false") await expandOpponent.click();
  await expect(opponentLap).toBeVisible();
  await opponentLap.getByRole("button", { name: /Compare/i }).click();
  await expect(page.getByTestId("lap-compare-workspace")).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("lapA")).toBe(String(referenceLapId));
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentRevision")).toBe(catalog.sourceRevision);
  await expect(page.getByTestId("opponent-comparison")).toContainText(session.driverName!);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("opponent-comparison")).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
  await expect(page.locator("[data-opponent-replay]")).toBeVisible({ timeout: 60_000 });
  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
  const canvas = scene.locator("canvas").first();
  // A real opponent keeps its own recorded world height; only the tyre-radius lift is guaranteed.
  await expect.poll(async () => Number(await canvas.getAttribute("data-b-rendered-car-world-y"))).toBeGreaterThanOrEqual(0.36);
  const racingLineSwitch = page.locator("[data-racing-line-mode]");
  await selectRacingLineMode(racingLineSwitch, "off");
  await expect.poll(async () => await canvas.getAttribute("data-estimated-racing-line-visible")).toBe("false");
  await selectRacingLineMode(racingLineSwitch, "track");
  await expect.poll(async () => await canvas.getAttribute("data-estimated-racing-line-visible")).toBe("true");
  await expect(canvas).toHaveAttribute("data-b-rendered-path-world-y", "0");
  for (const side of ["a", "b"] as const) {
    await expect.poll(async () => Number(await canvas.getAttribute(`data-${side}-estimated-racing-line-segments`))).toBeGreaterThan(0);
    await expect.poll(async () => await canvas.getAttribute(`data-${side}-estimated-racing-line-visible`)).toBe("true");
  }
  await expect(page.getByText("Recorded replay could not be loaded.")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("recorded-opponent-comparison.png"), fullPage: true });
  expect(browserErrors.errors).toEqual([]);
}
test.describe("LMU real opponent recording", () => {
  // The project is fullyParallel; keep both tests on one worker so they share the import.
  test.describe.configure({ mode: "default" });
  const real = importOncePerDescribe("sessions/lmu-real-opponents-2026-10-22.bin.gz", "pw-real");
  test("OS-E3 imports real recording and compares an individual opponent lap", async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await exerciseRealOpponentSessions(page, request, real());
  });

  test("OS-E3 mobile opens replay, telemetry panel and comparison for an individual opponent lap", async ({ page, request }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const browserErrors = collectBrowserErrors(page);
    const fixture = real();
    const { catalog, candidate, session } = await findRecordedOpponent(request, fixture);
    await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
    const sessionRow = page.locator("[data-session-row]").filter({ hasText: "Bahrain Outer Circuit" }).first();
    await expect(sessionRow).toBeVisible();
    const automaticCatalog = page.waitForResponse((response) => /\/api\/laps\/\d+\/opponent-laps$/.test(new URL(response.url()).pathname) && response.ok());
    await sessionRow.click();
    const opponentSessions = page.locator('[data-testid="opponent-sessions"]:visible');
    await expect(opponentSessions).toBeVisible();
    const referenceLapId = ((await (await automaticCatalog).json()) as OpponentLapCatalog).playerLapId;
    const opponent = page.locator('[data-testid="opponent-session"]:visible').filter({ hasText: session.driverName! }).first();
    const expandOpponent = opponent.locator("[aria-controls]");
    await expandOpponent.click();
    await expect(expandOpponent).toHaveAttribute("aria-expanded", "true");
    const opponentLap = opponent.locator(`[data-testid="opponent-lap"][data-opponent-lap-id="${candidate.opponentLapId}"]`);
    await expect(opponentLap).toBeVisible();
    await expect(opponentLap).toContainText("Partial lap coverage");
    await page.screenshot({ path: test.info().outputPath("recorded-opponent-sessions.png"), fullPage: true });

    const semanticResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/laps/${referenceLapId}/opponent-laps/${candidate.opponentLapId}/semantic-telemetry` && response.ok());
    await opponentLap.getByRole("button", { name: /Replay/i }).click();
    const semantic = await (await semanticResponse).json() as OpponentSemanticLapTelemetry;
    await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready", { timeout: 60_000 });
    await expect.poll(() => new URL(page.url()).pathname).toBe(`/lmu/sessions/${fixture.sessionId}/replay/${referenceLapId}`);
    await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
    const scene = page.locator("[data-spectate-scene]");
    await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
    const replayCanvas = scene.locator("canvas").first();
    await expect(replayCanvas).toHaveAttribute("data-side-a-state", "ready");

    const inputs = page.locator("section").filter({ has: page.locator('[data-pedal="inputs.brake"]') });
    await expect(inputs.locator('svg[role="img"]').first()).toBeVisible();
    await expect(inputs.locator('[data-pedal="inputs.brake"]')).toHaveAttribute("aria-label", /—/);
    const telemetryToggle = page.locator('[data-panel-toggle="replay-telemetry-panel"]');
    if ((await telemetryToggle.getAttribute("aria-expanded")) !== "true") await telemetryToggle.click();
    await page.getByRole("tab", { name: "Dynamics", exact: true }).click();
    const speedChannel = page.locator('[data-channel-id="motion.speed"]');
    await expect(speedChannel).toBeVisible();
    await expect(speedChannel).toHaveAttribute("data-center-time", "0");
    const speedFactor = (await speedChannel.innerText()).includes("km/h") ? 3.6 : 2.23694;
    const speedValue = speedChannel.locator("canvas[data-current-a]");
    const initialSpeed = Number(semantic.envelopes[0]!.values.find((value) => value.semanticId === "motion.speed")!.value);
    await expect.poll(async () => Number(await speedValue.getAttribute("data-current-a"))).toBeCloseTo(initialSpeed * speedFactor, 2);

    const nativeFrame = semantic.envelopes[7]!;
    const nativeTime = (nativeFrame.observedAt.milliseconds - semantic.envelopes[0]!.observedAt.milliseconds) / 1000;
    await page.getByRole("slider", { name: "Replay position" }).evaluate((element, time) => {
      const input = element as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(time));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, nativeTime);
    await expect.poll(async () => Number(await page.locator("[data-spectate-playback]").getAttribute("data-time"))).toBeCloseTo(nativeTime, 3);
    await expect.poll(async () =>
      (await replayCanvas.getAttribute("data-a-marker-visible")) === "true" ||
      (await replayCanvas.getAttribute("data-a-car-visible")) === "true"
    ).toBe(true);
    const nativeSpeed = Number(nativeFrame.values.find((value) => value.semanticId === "motion.speed")!.value);
    const nativeX = Number(nativeFrame.values.find((value) => value.semanticId === "motion.position-x")!.value);
    await expect.poll(async () => Number(await speedValue.getAttribute("data-current-a"))).toBeCloseTo(nativeSpeed * speedFactor, 2);
    await expect.poll(async () => Number(await replayCanvas.getAttribute("data-a-x"))).toBeCloseTo(nativeX, 3);

    await page.goBack({ waitUntil: "domcontentloaded" });
    await expect(sessionRow).toBeVisible();
    await sessionRow.click();
    await expect(opponentSessions).toBeVisible();
    await expect(expandOpponent).toHaveAttribute("aria-expanded", "true");
    await opponentLap.getByRole("button", { name: /Compare/i }).click();
    await expect(page.getByTestId("lap-compare-workspace")).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("lapA")).toBe(String(referenceLapId));
    await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(candidate.opponentLapId);
    await expect.poll(() => new URL(page.url()).searchParams.get("opponentRevision")).toBe(catalog.sourceRevision);
    await expect(page.getByTestId("opponent-comparison")).toContainText(session.driverName!);
    await expect(page.locator("[data-opponent-replay]")).toBeVisible({ timeout: 60_000 });
    await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
    await expect(page.getByText("Recorded replay could not be loaded.")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("recorded-opponent-comparison.png"), fullPage: true });
    expect(browserErrors.errors).toEqual([]);
  });
});

test("OS-E4 renders native 200 ms opponent cadence and preserves real source gaps", async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const identity = `pw-cadence-${crypto.randomUUID()}`;
  const fixture = await importFixture(request, identity, makeLmuOpponentCapture({
    identity,
    frequencyHz: 20,
    opponentScoringHz: 5,
    raceLineBoundaryFixture: true,
  }));
  try {
    const catalog = await waitForReadyCatalog(request, fixture.lap.id);
    const sourceSession = catalog.sessions.find((entry) => entry.driverName === "Controlled opponent");
    expect(sourceSession).toBeDefined();
    const candidate = catalog.laps.find((entry) => sourceSession!.lapIds.includes(entry.opponentLapId) && entry.mode === "telemetry");
    expect(candidate).toBeDefined();
    const semanticResponse = await request.get(`/api/laps/${fixture.lap.id}/opponent-laps/${candidate!.opponentLapId}/semantic-telemetry?sourceRevision=${encodeURIComponent(catalog.sourceRevision)}`, {
      headers: { "X-Game-Id": "lmu" },
    });
    expect(semanticResponse.ok(), await semanticResponse.text()).toBe(true);
    const semantic = await semanticResponse.json() as OpponentSemanticLapTelemetry;
    const gapIndex = semantic.envelopes.findIndex((frame, index) => index > 0 &&
      (frame.sequence > semantic.envelopes[index - 1]!.sequence + 1 ||
        frame.observedAt.milliseconds - semantic.envelopes[index - 1]!.observedAt.milliseconds > 300));
    expect(gapIndex).toBeGreaterThan(0);
    for (let index = 1; index < gapIndex; index++) {
      expect(semantic.envelopes[index]!.sequence - semantic.envelopes[index - 1]!.sequence).toBe(1);
      expect(semantic.envelopes[index]!.observedAt.milliseconds - semantic.envelopes[index - 1]!.observedAt.milliseconds).toBeCloseTo(200, 0);
    }
    await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
    const track = "RaceIQ Opponent Fixture";
    const sessionSearch = page.getByRole("searchbox", { name: "Search track, car or note" });
    await sessionSearch.fill(identity.slice(0, 20));
    const sessionRow = page.locator("[data-session-row]").filter({ hasText: track }).first();
    await expect(sessionRow).toBeVisible();
    const automaticCatalog = page.waitForResponse((response) => /\/api\/laps\/\d+\/opponent-laps$/.test(new URL(response.url()).pathname) && response.ok());
    await sessionRow.click();
    const referenceLapId = ((await (await automaticCatalog).json()) as OpponentLapCatalog).playerLapId;
    await expect(page.getByTestId("opponent-player-lap")).toHaveCount(0);
    const opponent = page.locator('[data-testid="opponent-session"]:visible').filter({ hasText: "Controlled opponent" });
    await opponent.locator("[aria-controls]").click();
    const opponentLap = opponent.locator(`[data-testid="opponent-lap"][data-opponent-lap-id="${candidate!.opponentLapId}"]`);
    await expect(opponentLap).toBeVisible();
    const replayRequests: string[] = [];
    page.on("request", (event) => replayRequests.push(event.url()));
    await opponentLap.getByRole("button", { name: /Replay/i }).click();
    await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready", { timeout: 60_000 });
    const replay = page.locator("[data-spectate-playback]");
    const canvas = page.locator("[data-spectate-scene] canvas").first();
    await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
    await expect(canvas).toHaveAttribute("data-side-a-state", "ready");
    await expect.poll(async () =>
      (await canvas.getAttribute("data-a-marker-visible")) === "true" ||
      (await canvas.getAttribute("data-a-car-visible")) === "true"
    ).toBe(true);
    const racingLine = page.locator("[data-racing-line-mode]");
    await expect(racingLine).toHaveAttribute("data-racing-line-mode", "track");
    await expect.poll(async () => Number(await canvas.getAttribute("data-a-estimated-racing-line-segments"))).toBeGreaterThan(0);
    await expect(canvas).toHaveAttribute("data-a-rendered-car-world-y", "0.36");
    await expect(canvas).toHaveAttribute("data-a-rendered-path-world-y", "0");
    const speedChannel = page.locator('[data-channel-id="motion.speed"]');
    const telemetryToggle = page.locator('[data-panel-toggle="replay-telemetry-panel"]');
    if ((await telemetryToggle.getAttribute("aria-expanded")) !== "true") await telemetryToggle.click();
    await page.getByRole("tab", { name: "Dynamics", exact: true }).click();
    await expect(speedChannel).toBeVisible();
    const speedValue = speedChannel.locator("canvas[data-current-a]");
    const play = replay.getByRole("button", { name: /^(Play|Pause) replay$/ });
    await play.click();
    await expect(replay).toHaveAttribute("data-playing", "true");
    await expect.poll(async () => Number(await replay.getAttribute("data-time"))).toBeGreaterThan(0.4);
    await expect(canvas).toHaveAttribute("data-side-a-state", "ready");
    await expect(canvas).toHaveAttribute("data-a-x", /^-?\d/);
    await expect(speedValue).toHaveAttribute("data-current-a", /^-?\d/);
    await play.click();
    await expect(replay).toHaveAttribute("data-playing", "false");
    const beforeGap = semantic.envelopes[gapIndex - 1]!;
    const afterGap = semantic.envelopes[gapIndex]!;
    const startTime = semantic.envelopes[0]!.observedAt.milliseconds;
    const gapTime = (beforeGap.observedAt.milliseconds + afterGap.observedAt.milliseconds - 2 * startTime) / 2000;
    await page.getByRole("slider", { name: "Replay position" }).evaluate((element, time) => {
      const input = element as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(time));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, gapTime);
    await expect.poll(async () => Number(await replay.getAttribute("data-time"))).toBeCloseTo(gapTime, 3);
    await expect.poll(async () => canvas.getAttribute("data-a-x")).toBe("");
    expect(replayRequests.some((url) => url.includes(`/api/laps/${referenceLapId}/opponent-laps/${candidate!.opponentLapId}/semantic-telemetry`))).toBe(true);
    expect(replayRequests.some((url) => url.includes(`/api/laps/${referenceLapId}/semantic-telemetry`))).toBe(false);
    expect(replayRequests.some((url) => url.includes("/opponent-comparison"))).toBe(false);
  } finally {
    await removeFixture(request, fixture.sessionId);
  }
});

test("[E7] U4 drives real opponent index states, visible polling, readiness, and status-only refresh", async ({ browser, request }) => {
  test.setTimeout(360_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const browserErrors = collectBrowserErrors(page);
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-test-data-lmu-opponent-u4-"));
  const websocketConnections: Array<{ event: "opened" | "closed" | "error"; url: string; detail?: string }> = [];
  const websocketFrameDiagnostics: Array<{ kind: "text" | "binary"; byteLength: number; preview: string; classification: string }> = [];
  let onboardingCompleteFrameReceived = false;
  const opponentCatalogUpdates: Array<{ url: string }> = [];
  const heldBarriers = new Set<string>();
  let cold: OpponentColdLoadServer | null = null;
  const catalogReads = new Map<number, number[]>();
  page.on("websocket", (socket) => {
    const url = socket.url().slice(0, 500);
    const recordConnection = (event: "opened" | "closed" | "error", detail?: string) => {
      if (websocketConnections.length < 40) websocketConnections.push({ event, url, ...(detail ? { detail: detail.slice(0, 200) } : {}) });
    };
    recordConnection("opened");
    socket.on("close", () => recordConnection("closed"));
    socket.on("socketerror", (error) => recordConnection("error", error));
    socket.on("framereceived", (event) => {
      const payload: unknown = event && typeof event === "object" && "payload" in event ? event.payload : event;
      const isText = typeof payload === "string";
      const isBuffer = Buffer.isBuffer(payload);
      const bytes = isText ? Buffer.from(payload, "utf8") : isBuffer ? payload : Buffer.alloc(0);
      const frame = isText ? payload : "";
      let classification = isText ? "text" : isBuffer ? "binary:Buffer" : "binary:unsupported";
      if (isText) {
        try {
          const parsed: unknown = JSON.parse(frame);
          const type = parsed && typeof parsed === "object" && "type" in parsed && typeof parsed.type === "string"
            ? parsed.type
            : typeof parsed;
          classification = `json:${type}`;
        } catch {
          classification = "malformed-json";
        }
      }
      if (websocketFrameDiagnostics.length < 40) {
        const preview = isText
          // eslint-disable-next-line no-control-regex -- Escape control characters before writing WebSocket diagnostics.
          ? frame.slice(0, 160).replace(/("(?:[^"\\]|\\.)*(?:token|secret|password|authorization|cookie|api[_-]?key)(?:[^"\\]|\\.)*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"<REDACTED>"').replace(/[\u0000-\u001f\u007f]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`)
          : bytes.subarray(0, 24).toString("hex");
        websocketFrameDiagnostics.push({ kind: isText ? "text" : "binary", byteLength: bytes.length, preview, classification });
      }
      if (classification === "json:onboarding_complete") onboardingCompleteFrameReceived = true;
      if (isText && frame.includes("lmu-opponent-catalog-updated") && opponentCatalogUpdates.length < 10) {
        opponentCatalogUpdates.push({ url });
      }
    });
  });
  page.on("request", (browserRequest) => {
    const match = /^\/api\/laps\/(\d+)\/opponent-laps$/.exec(new URL(browserRequest.url()).pathname);
    if (match) {
      const lapId = Number(match[1]);
      const reads = catalogReads.get(lapId) ?? [];
      reads.push(Date.now());
      catalogReads.set(lapId, reads);
    }
  });
  const readCount = (lapId: number) => catalogReads.get(lapId)?.length ?? 0;
  try {
    cold = await startOpponentColdLoadServer({ dataDir });
    const isolatedSettings = await request.get(new URL("/api/settings", cold.baseURL).toString());
    expect(isolatedSettings.ok()).toBe(true);
    const isolatedUdpPort = (await isolatedSettings.json() as { udpPort: number }).udpPort;
    expect(isolatedUdpPort).toBeGreaterThanOrEqual(1024);
    const onboarding = await request.put(new URL("/api/settings", cold.baseURL).toString(), { data: { onboardingComplete: true } });
    expect(onboarding.ok(), `complete isolated server onboarding: ${await onboarding.text()}`).toBe(true);
    const updatedSettings = await request.get(new URL("/api/settings", cold.baseURL).toString());
    expect(updatedSettings.ok()).toBe(true);
    expect((await updatedSettings.json() as { udpPort: number }).udpPort).toBe(isolatedUdpPort);
    const waitBarrier = async (name: string, sourcePath?: string) => {
      const barrier = await cold!.waitForBarrier(name, sourcePath ? { sourcePath } : undefined);
      heldBarriers.add(barrier.id);
      return barrier;
    };
    const releaseBarrier = async (id: string) => {
      await cold!.releaseBarrier(id);
      heldBarriers.delete(id);
    };
    const failBarrier = async (id: string) => {
      await cold!.failBarrier(id);
      heldBarriers.delete(id);
    };
    const populated = await startLiveOpponentCapture(cold, request, `u4-populated-${crypto.randomUUID()}`);
    const populatedUrl = compareUrlForLap(cold.baseURL, populated.lap);
    await page.goto(populatedUrl, { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-opponent-state="waiting-finalization"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-opponent-state="waiting-finalization"]')).toContainText("after recording ends");
    expect(await cold.isSessionActive()).toBe(true);
    const baselineOnboarding = await request.put(new URL("/api/settings", cold.baseURL).toString(), { data: { onboardingComplete: true } });
    expect(baselineOnboarding.ok(), `trigger onboarding_complete WebSocket baseline: ${await baselineOnboarding.text()}`).toBe(true);
    await expect.poll(() => onboardingCompleteFrameReceived, { timeout: 5_000 }).toBe(true);

    await cold.holdAt("source-discovery-complete", { sourcePath: populated.sourcePath });
    await cold.holdAt("admission-granted", { sourcePath: populated.sourcePath });
    await cold.holdAt("before-publication-fence", { sourcePath: populated.sourcePath });
    await finalizeLiveOpponentCapture(cold);
    const discovery = await waitBarrier("source-discovery-complete", populated.sourcePath);
    expect(discovery.sourcePath).toBe(populated.sourcePath);
    const queued = await waitForCatalogState(request, populated.lap.id, "queued", cold.baseURL);
    expect(queued.laps).toEqual([]);
    try {
      await expect(page.locator('[data-opponent-state="queued"]')).toBeVisible({ timeout: 30_000 });
    } catch (error) {
      throw new Error(
        `[E7] UI did not transition to queued after API reported queued. ` +
          `WebSocket connections: ${JSON.stringify(websocketConnections)}; ` +
          `onboarding_complete baseline frame received: ${onboardingCompleteFrameReceived}; ` +
          `received frame diagnostics (max 40; preview redacted/bounded): ${JSON.stringify(websocketFrameDiagnostics)}; ` +
          `opponent catalog frames (max 10): ${JSON.stringify(opponentCatalogUpdates)}; ` +
          `catalog requests: ${readCount(populated.lap.id)}; URL: ${populatedUrl}; ` +
          `DOM: ${JSON.stringify(await page.locator("body").innerText().catch(() => "<unavailable>"))}`,
        { cause: error },
      );
    }
    await disableOpponentActions(page);

    await releaseBarrier(discovery.id);
    await cold.releaseHold("source-discovery-complete");
    const admission = await waitBarrier("admission-granted", populated.sourcePath);
    expect(admission.sourcePath).toBe(populated.sourcePath);
    await releaseBarrier(admission.id);
    const publicationFence = await Promise.race([
      waitBarrier("before-publication-fence", populated.sourcePath).then((barrier) => ({ barrier })),
      Promise.any([
        cold.waitForRuntimeEvent("worker-error", { sourcePath: populated.sourcePath }),
        cold.waitForRuntimeEvent("candidate-error", { sourcePath: populated.sourcePath }),
      ]).then((event) => {
        throw new Error(`[E7] ${event.type} before publication fence: ${JSON.stringify(event).slice(0, 4_000)}`);
      }),
      cold.waitForRuntimeEvent("worker-yielded", { sourcePath: populated.sourcePath }).then((event) => {
        throw new Error(`[E7] worker yielded before publication fence: ${JSON.stringify(event).slice(0, 4_000)}`);
      }),
    ]);
    expect(publicationFence.barrier.sourcePath).toBe(populated.sourcePath);
    await waitForCatalogState(request, populated.lap.id, "building", cold.baseURL);
    await expect(page.locator('[data-opponent-state="building"]')).toBeVisible({ timeout: 30_000 });
    await disableOpponentActions(page);

    await page.goto(populatedUrl, { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-processing-state="processing"]')).toContainText("Processing…", { timeout: 30_000 });
    await expect(page.getByText("Select two laps above to compare", { exact: true })).toHaveCount(0);
    await disableOpponentActions(page);
    await releaseBarrier(publicationFence.barrier.id);
    const readyCatalog = await waitForCatalogState(request, populated.lap.id, "ready", cold.baseURL);
    expect(readyCatalog.laps.length).toBeGreaterThan(0);
    const comparable = readyCatalog.laps.find((lap) => lap.mode === "telemetry" && lap.comparableSemanticIds.length > 0);
    expect(comparable, "real controlled capture should publish a selectable telemetry opponent").toBeDefined();
    await page.locator("#compare-opponent-driver").click();
    await page.getByRole("option").filter({ hasText: "Controlled opponent" }).first().click();
    await page.locator("#compare-opponent-lap").click();
    await page.getByRole("option").first().click();
    await page.getByRole("button", { name: "Lap compare", exact: true }).click();
    await expect(page.getByTestId("opponent-comparison")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("[data-opponent-replay]")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });

    const empty = await startLiveOpponentCapture(cold, request, `u4-empty-${crypto.randomUUID()}`, false);
    // Empty retained companions become ready without an opponent-index worker.
    await cold.holdAt("source-discovery-complete", { sourcePath: empty.sourcePath });
    await finalizeLiveOpponentCapture(cold);
    const emptyDiscovery = await waitBarrier("source-discovery-complete", empty.sourcePath);
    expect(emptyDiscovery.sourcePath).toBe(empty.sourcePath);
    await releaseBarrier(emptyDiscovery.id);
    await cold.releaseHold("source-discovery-complete");
    const emptyCatalog = await waitForCatalogState(request, empty.lap.id, "ready", cold.baseURL);
    expect(emptyCatalog.laps).toEqual([]);
    await page.goto(compareUrlForLap(cold.baseURL, empty.lap), { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-opponent-state="ready-empty"]')).toBeVisible({ timeout: 30_000 });
    await disableOpponentActions(page);

    const failed = await startLiveOpponentCapture(cold, request, `u4-failed-${crypto.randomUUID()}`);
    await page.goto(compareUrlForLap(cold.baseURL, failed.lap), { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-opponent-state="waiting-finalization"]')).toBeVisible({ timeout: 30_000 });
    await cold.holdAt("source-discovery-complete", { sourcePath: failed.sourcePath });
    await cold.holdAt("admission-granted", { sourcePath: failed.sourcePath });
    await cold.holdAt("before-publication-fence", { sourcePath: failed.sourcePath });
    await finalizeLiveOpponentCapture(cold);
    const failedDiscovery = await waitBarrier("source-discovery-complete", failed.sourcePath);
    expect(failedDiscovery.sourcePath).toBe(failed.sourcePath);
    await releaseBarrier(failedDiscovery.id);
    await cold.releaseHold("source-discovery-complete");
    const failedAdmission = await waitBarrier("admission-granted", failed.sourcePath);
    expect(failedAdmission.sourcePath).toBe(failed.sourcePath);
    await releaseBarrier(failedAdmission.id);
    const failedFence = await waitBarrier("before-publication-fence", failed.sourcePath);
    expect(failedFence.sourcePath).toBe(failed.sourcePath);
    await expect(page.locator('[data-opponent-state="building"]')).toBeVisible({ timeout: 30_000 });
    await failBarrier(failedFence.id);
    await waitForCatalogState(request, failed.lap.id, "failed", cold.baseURL);
    await expect(page.locator('[data-opponent-state="failed"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-opponent-state="failed"]')).toContainText("preparation failed");
    await disableOpponentActions(page);
    const failedReads = readCount(failed.lap.id);
    await page.getByRole("button", { name: "Refresh status", exact: true }).click();
    await expect.poll(() => readCount(failed.lap.id), { timeout: 5_000, intervals: [100, 200, 400] }).toBe(failedReads + 1);
    const refreshedStatus = await request.get(new URL(`/api/laps/${failed.lap.id}/opponent-laps`, cold.baseURL).toString(), { headers: { "X-Game-Id": "lmu" } });
    expect(refreshedStatus.ok()).toBe(true);
    expect(await refreshedStatus.json()).toMatchObject({ indexState: "failed", laps: [] });
    expect(browserErrors.errors).toEqual([]);
  } finally {
    if (cold) {
      for (const barrierId of heldBarriers) {
        try { await cold.releaseBarrier(barrierId); } catch {}
      }
    }
    await context.close();
    await cold?.stop();
    await removeProcessDirectory(dataDir);
  }
});

test("OS-E4 lists only comparable opponent laps and retains timing-only drivers", async ({ page, request }) => {
  test.setTimeout(120_000);
  const identity = `pw-filter-${crypto.randomUUID()}`;
  const fixture = await importFixture(request, identity, makeLmuOpponentCapture({ identity, timingOnlyOpponent: true }));
  try {
    const catalog = await waitForReadyCatalog(request, fixture.lap.id);
    const controlled = catalog.sessions.find((session) => session.driverName === "Controlled opponent");
    const available = catalog.laps.filter((lap) => controlled!.lapIds.includes(lap.opponentLapId) && lap.mode !== "unavailable");
    expect(catalog.laps.some((lap) => lap.mode === "timing-only" && lap.lapTime.value === 18)).toBe(true);
    expect(catalog.laps.some((lap) => lap.mode === "unavailable")).toBe(true);
    const partial = available.find((lap) => lap.mode === "telemetry" && lap.coverage === "partial");
    expect(partial, "partial source-backed geometry remains selectable").toBeDefined();
    expect(available.some((lap) => lap.lapTime.value === 18)).toBe(true);
    const params = new URLSearchParams({ track: fixture.lap.trackId!, carA: fixture.lap.carId!, lapA: String(fixture.lap.id) });
    await page.goto(`/lmu/compare?${params}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Opponents", exact: true }).click();
    const driverSelect = page.locator("#compare-opponent-driver");
    await expect(driverSelect).toBeEnabled();
    await driverSelect.click();
    await expect(page.getByRole("option")).toHaveCount(2);
    await expect(page.getByRole("option").filter({ hasText: "Timing-only opponent" })).toBeVisible();
    await page.getByRole("option", { name: /Controlled opponent/ }).click();
    const lapSelect = page.locator("#compare-opponent-lap");
    await lapSelect.click();
    await expect(page.getByRole("option")).toHaveCount(available.length);
    await expect(page.getByRole("option", { disabled: true })).toHaveCount(0);
    const partialOption = page.getByRole("option", { name: new RegExp(`· Lap ${partial!.lapNumber} ·`) });
    await expect(partialOption).toBeVisible();
    await partialOption.click();
    await page.getByRole("button", { name: "Lap compare", exact: true }).click();
    await expect(page.getByTestId("opponent-comparison")).toContainText("Controlled opponent");
    await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(partial!.opponentLapId);
    await expect(page.getByTestId("opponent-comparison")).toContainText("Partial");
    await page.screenshot({ path: test.info().outputPath("comparable-opponent-laps.png"), fullPage: true });
  } finally {
    await removeFixture(request, fixture.sessionId);
  }
});

test("Opponent replay picker applies alternate lap and Sessions restores session scroll", async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);
  const identity = `pw-picker-back-${crypto.randomUUID()}`;
  let fixture: ImportedFixture | null = null;
  try {
    fixture = await importFixture(request, identity, makeLmuOpponentCapture({ identity, opponentCount: 15 }));
    const [catalog, alternatePlayerLap] = await Promise.all([
      waitForReadyCatalog(request, fixture.lap.id),
      (async () => {
        const playerLapsResponse = await request.get(`/api/laps?gameId=lmu&sessionId=${fixture!.sessionId}`);
        expect(playerLapsResponse.ok()).toBe(true);
        const playerLaps = await playerLapsResponse.json() as LapMeta[];
        const otherPlayerLap = playerLaps.find((lap) => lap.id !== fixture!.lap.id);
        expect(otherPlayerLap, "controlled fixture provides another player lap").toBeDefined();
        return waitForLmuLapReadyAt(request, baseURL!, otherPlayerLap!.id, fixture!.sessionId);
      })(),
    ]);
    const opponentSession = catalog.sessions.find((session) => session.driverName === "Controlled opponent 15");
    expect(opponentSession).toBeDefined();
    const sessionLaps = catalog.laps.filter((lap) => opponentSession!.lapIds.includes(lap.opponentLapId));
    const selectedLap = sessionLaps.find((lap) => lap.mode === "telemetry");
    const alternateLap = sessionLaps.find((lap) =>
      lap.opponentLapId !== selectedLap?.opponentLapId &&
      lap.mode === "telemetry" && lap.coverage === "complete" && lap.validity === "unknown");
    expect(selectedLap, "controlled fixture provides replayable opponent lap").toBeDefined();
    expect(alternateLap, "controlled fixture provides another complete opponent lap with unknown native validity").toBeDefined();
    expect(alternateLap!.lapTime).toMatchObject({ state: "ok", value: 18 });
    await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
    await page.getByRole("searchbox", { name: "Search track, car or note" }).fill(identity.slice(0, 20));
    const sessionRow = page.locator("[data-session-row]").filter({ hasText: "RaceIQ Opponent Fixture" }).first();
    await sessionRow.click();
    const section = page.locator('[data-testid="opponent-sessions"]:visible');
    const opponent = section.getByTestId("opponent-session").filter({ hasText: opponentSession!.driverName! });
    await expect(section.getByTestId("opponent-session")).toHaveCount(15);
    const scroller = section.locator(":scope > [data-slot=table-container]");
    await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    const expand = opponent.locator("[aria-controls]");
    await expand.click();
    const opponentLap = opponent.locator(`[data-testid="opponent-lap"][data-opponent-lap-id="${selectedLap!.opponentLapId}"]`);
    await expect(opponentLap).toBeVisible();
    await opponentLap.getByRole("button", { name: /Replay/i }).scrollIntoViewIfNeeded();
    const scrollTop = await scroller.evaluate((element) => element.scrollTop);
    expect(scrollTop).toBeGreaterThan(0);
    await opponentLap.getByRole("button", { name: /Replay/i }).click();
    await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready", { timeout: 60_000 });
    const replay = page.getByTestId("opponent-lap-replay");
    await expect(replay).toHaveAttribute("data-opponent-lap-id", selectedLap!.opponentLapId);
    const picker = replay.locator("header").getByRole("combobox", { name: "Recorded opponent lap" });
    await expect(picker).toHaveValue(new RegExp(`· Lap ${selectedLap!.lapNumber} ·`));
    await picker.fill(`Lap ${alternateLap!.lapNumber} ·`);
    await picker.press("ArrowDown");
    await picker.press("Enter");
    await expect.poll(() => new URL(page.url()).searchParams.get("opponentLap")).toBe(alternateLap!.opponentLapId);
    await expect(replay).toHaveAttribute("data-opponent-lap-id", alternateLap!.opponentLapId);
    await expect(replay).toHaveAttribute("data-opponent-state", "ready");
    await expect(picker).toHaveValue(new RegExp(`· Lap ${alternateLap!.lapNumber} ·`));
    await expect(replay.getByRole("button", { name: "Lap compare", exact: true })).toHaveCount(0);
    await expect(replay.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    const driverPicker = replay.locator("header").getByRole("combobox", { name: "Driver" });
    await driverPicker.fill("Me");
    await driverPicker.press("ArrowDown");
    await driverPicker.press("Enter");
    const playerLapPicker = replay.locator("header").getByRole("combobox", { name: "Lap", exact: true });
    await playerLapPicker.fill(`Lap ${alternatePlayerLap!.lapNumber} ·`);
    await playerLapPicker.press("ArrowDown");
    await playerLapPicker.press("Enter");
    await expect.poll(() => new URL(page.url()).pathname).toBe(`/lmu/sessions/${fixture.sessionId}/replay/${alternatePlayerLap!.id}`);
    await expect.poll(() => new URL(page.url()).searchParams.has("opponentLap")).toBe(false);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-lap-id", alternateLap!.opponentLapId);
    await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready");
    await replay.locator("header").getByRole("button", { name: "Sessions", exact: true }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/lmu/sessions");
    const restoredSection = page.locator('[data-testid="opponent-sessions"]:visible');
    await expect(restoredSection.getByTestId("opponent-session").filter({ hasText: opponentSession!.driverName! })
      .locator("[aria-controls]")).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => restoredSection.locator(":scope > [data-slot=table-container]").evaluate((element) => element.scrollTop)).toBe(scrollTop);
  } finally {
    if (fixture) await removeFixture(request, fixture.sessionId);
  }
});

test.describe("LMU real grid recording", () => {
  test.describe.configure({ mode: "default" });
  const grid = importOncePerDescribe("sessions/lmu-real-opponents-grid-2026-10-22.bin.gz", "pw-real-grid");
  test("Recorded opponents scroll inside the session child table without a player-lap picker", async ({ page, request }) => {
    test.setTimeout(120_000);
    const fixture = grid();
    await waitForReadyCatalog(request, fixture.lap.id);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
      const sessionRow = page.locator("[data-session-row]").filter({ hasText: "Bahrain Outer Circuit" }).first();
      await sessionRow.click();
      const section = page.locator('[data-testid="opponent-sessions"]:visible');
      await expect(section.getByTestId("opponent-session")).toHaveCount(15);
      await expect(section.getByRole("combobox")).toHaveCount(0);
      const scroller = section.locator(":scope > [data-slot=table-container]");
      const metrics = await scroller.evaluate((element) => ({
        width: element.clientWidth,
        contentWidth: element.scrollWidth,
        height: element.clientHeight,
        contentHeight: element.scrollHeight,
        sectionWidth: element.parentElement!.clientWidth,
      }));
      expect(metrics.width).toBeLessThanOrEqual(metrics.sectionWidth);
      expect(metrics.width).toBeLessThan(width);
      expect(metrics.contentHeight).toBeGreaterThan(metrics.height);
      expect(metrics.contentWidth).toBeLessThanOrEqual(metrics.width);
      await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      const lastOpponent = section.getByTestId("opponent-session").last();
      await lastOpponent.getByRole("button").click();
      await expect(lastOpponent.getByRole("button").first()).toHaveAttribute("aria-expanded", "true");
      await expect(lastOpponent.getByTestId("opponent-lap").first()).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`opponent-child-table-${width}.png`), fullPage: true });
    }
  });

  test("OS-E2 preserves all 15 recorded opponents as individual session records", async ({ page, request }) => {
    test.setTimeout(120_000);
    const fixture = grid();
    const catalog = await waitForReadyCatalog(request, fixture.lap.id);
    expect(catalog.sessions.map((entry) => entry.vehicleId).sort((a, b) => a - b))
      .toEqual([16, 17, 18, 20, 22, 24, 30, 32, 34, 35, 37, 47, 50, 51, 53]);
    expect(catalog.sessions.find((entry) => entry.vehicleId === 16)?.driverName).toBe("Monsieur PTITRAIN");
    expect(catalog.sessions.find((entry) => entry.vehicleId === 17)?.driverName).toBe("cleverson santos");
    for (const session of catalog.sessions) {
      expect(session.lapIds).toEqual(catalog.laps.filter((lap) => lap.vehicleId === session.vehicleId && lap.incarnation === session.incarnation).map((lap) => lap.opponentLapId));
    }
    await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
    await page.locator("[data-session-row]").filter({ hasText: "Bahrain Outer Circuit" }).first().click();
    await expect(page.getByTestId("opponent-player-lap")).toHaveCount(0);
    await expect(page.locator('[data-testid="opponent-session"]:visible')).toHaveCount(15);
    await expect(page.locator('[data-testid="opponent-session"]:visible').filter({ hasText: "cleverson santos" })).toHaveCount(1);
    await expect(page.locator('[data-testid="opponent-session"]:visible').filter({ hasText: "A Cooper#3593" })).toHaveCount(0);
    const gridOpponent = page.getByTestId("opponent-session").filter({ hasText: "cleverson santos" }).filter({ visible: true });
    await expect(gridOpponent.locator("[data-opponent-time]")).toHaveCount(0);
    await expect(gridOpponent.getByRole("button", { name: "1 lap cleverson santos", exact: true })).toHaveAttribute("aria-expanded", "false");
    await page.screenshot({ path: test.info().outputPath("recorded-opponent-grid.png"), fullPage: true });
    const comparable = catalog.laps.filter((entry) => entry.mode === "telemetry");
    expect(comparable.length, "native grid retains comparable scoring geometry despite missing completed-lap timing").toBeGreaterThan(0);
    expect(comparable.every((entry) => entry.validity === "unknown" && entry.coverage === "partial")).toBe(true);
    const params = new URLSearchParams({ track: fixture.lap.trackId!, carA: fixture.lap.carId!, lapA: String(fixture.lap.id) });
    await page.goto(`/lmu/compare?${params}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Opponents", exact: true }).click();
    await expect(page.locator("#compare-opponent-driver")).toBeEnabled();
    await page.locator("#compare-opponent-driver").click();
    const comparableDrivers = catalog.sessions.filter((session) =>
      session.lapIds.some((id) => comparable.some((lap) => lap.opponentLapId === id)));
    await expect(page.getByRole("option")).toHaveCount(comparableDrivers.length);
    await page.getByRole("option").first().click();
    await page.locator("#compare-opponent-lap").click();
    await page.getByRole("option").first().click();
    await expect(page.getByRole("button", { name: "Lap compare", exact: true })).toBeEnabled();
    await page.screenshot({ path: test.info().outputPath("native-grid-comparable-opponents.png"), fullPage: true });
  });
});

test("OS-E4 disables comparison when native opponent channels have no comparable data", async ({ page, request }) => {
  test.setTimeout(120_000);
  const identity = `pw-unavailable-${crypto.randomUUID()}`;
  const fixture = await importFixture(request, identity, makeLmuOpponentCapture({ identity, opponentMode: "unavailable" }));
  try {
    const catalog = await waitForReadyCatalog(request, fixture.lap.id);
    expect(catalog.sessions).toHaveLength(1);
    expect(catalog.laps.length).toBeGreaterThan(0);
    expect(catalog.laps.every((lap) => lap.mode === "unavailable" &&
      lap.lapTime.state !== "ok" && lap.reasons.includes("no-comparable-data"))).toBe(true);
    const params = new URLSearchParams({ track: fixture.lap.trackId!, carA: fixture.lap.carId!, lapA: String(fixture.lap.id) });
    await page.goto(`/lmu/compare?${params}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Opponents", exact: true }).click();
    await expect(page.locator("#compare-opponent-driver")).toBeDisabled();
    await expect(page.locator("#compare-opponent-lap")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Lap compare", exact: true })).toBeDisabled();
    const sessionSelect = page.getByRole("combobox", { name: "Sessions", exact: true });
    // The catalog loads after the controls render and closes a popup opened before it arrives; reopen until it lists the session.
    await expect(async () => {
      await page.keyboard.press("Escape");
      await sessionSelect.click();
      await sessionSelect.fill("");
      await expect(page.getByRole("option")).toHaveCount(catalog.sessions.length + 1, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await page.getByRole("option", { name: "Session 1", exact: true }).click();
    await expect(page.locator("#compare-opponent-driver")).toBeDisabled();
    await expect(page.locator("#compare-opponent-lap")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Lap compare", exact: true })).toBeDisabled();
    await expect(page.getByTestId("opponent-comparison")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("no-comparable-opponents.png"), fullPage: true });
  } finally {
    await removeFixture(request, fixture.sessionId);
  }
});

test.describe("LMU opponent comparison", () => {
  // The project is fullyParallel; keep both tests on one worker so they share the import and ZIP round trip.
  test.describe.configure({ mode: "default" });
  const cleanupSessionIds: number[] = [];
  let variant: OpponentComparisonVariant;
  let originalSettings: Settings | null = null;

  test.beforeAll(async ({ request }) => {
    test.setTimeout(240_000);
    const settingsResponse = await request.get("/api/settings");
    expect(settingsResponse.ok()).toBe(true);
    originalSettings = (await settingsResponse.json()) as Settings;
    const savedFalse = await request.put("/api/settings", { data: { recordLmuOpponents: false } });
    expect(savedFalse.ok()).toBe(true);
    variant = await importComparisonVariant(request, `pw-${crypto.randomUUID()}`, cleanupSessionIds);
    await verifyOpponentApi(request, variant, cleanupSessionIds);
  });

  test.afterAll(async ({ request }) => {
    if (originalSettings) {
      const restored = await request.put("/api/settings", { data: { recordLmuOpponents: originalSettings.recordLmuOpponents } });
      expect(restored.ok()).toBe(true);
    }
    if (cleanupSessionIds.length) {
      const cleanup = await request.post("/api/sessions/bulk-delete", { data: { ids: cleanupSessionIds } });
      expect(cleanup.ok(), "remove comparison fixture and ZIP round-trip sessions").toBe(true);
    }
  });

  test("mobile keyboard supports touch-sized viewport and keyboard selection", async ({ page, request }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const browserErrors = collectBrowserErrors(page);
    await selectRecordedOpponentLap(page, variant);
    await expect(page.locator("[data-opponent-replay]")).toBeVisible();
    const scene = page.locator("[data-spectate-scene]");
    await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "comparison fits viewport").toBe(true);
    await page.screenshot({ path: test.info().outputPath("opponent-comparison.png"), fullPage: true });
    const localized = await request.put("/api/settings", { data: { language: "de" } });
    expect(localized.ok()).toBe(true);
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByRole("combobox", { name: deMessages.label_driver, exact: true })).toHaveValue(/Controlled opponent/, { timeout: 30_000 });
      await expect(page.getByTestId("opponent-comparison")).toContainText(deMessages.compare_opponent_coverage_complete);
      await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath("opponent-comparison-de.png"), fullPage: true });
    } finally {
      const restored = await request.put("/api/settings", { data: { language: originalSettings!.language } });
      expect(restored.ok()).toBe(true);
    }
    expect(browserErrors.errors).toEqual([]);
  });

  // Removes the shared fixture's opponents, so it must run last.
  test("desktop keyboard imports retained history with recording disabled and selects exact lap through shared replay", async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await exerciseOpponentComparison(page, request, variant, cleanupSessionIds);
  });
});

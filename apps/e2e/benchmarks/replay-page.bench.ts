import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser } from "@playwright/test";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { getGame } from "@raceiq/shared/games/registry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";

/** Times opening a replay in the built app: `bun run build && bun run bench:replay-page --runs 5 --json <path>`. */
interface RecordedLap { game: GameId; sessionId: number; lapId: number }
interface Opening { usableMs: number; loadedMs: number; sceneMs: number; longestStallMs: number; megabytes: number; requests: number }

const ROOT = resolve(import.meta.dirname, "../../..");
const SETTLE_MS = 4_000;
const TIMEOUT_MS = 120_000;
const { values } = parseArgs({ options: { runs: { type: "string", default: "5" }, json: { type: "string" } } });
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");

async function recordLaps(directory: string): Promise<RecordedLap[]> {
  const output = join(directory, "laps.json");
  const child = Bun.spawn([process.execPath, "apps/backend/test/benchmarks/replay-page-laps.ts", output], {
    cwd: ROOT, stdout: "ignore", stderr: "inherit",
    env: { ...process.env, DATA_DIR: join(directory, "data"), DB_IN_MEMORY: undefined, RACEIQ_DISABLE_DATABASE: undefined, RACEIQ_TEST_MODE: undefined },
  });
  if (await child.exited !== 0) throw new Error("Recording the laps failed");
  return JSON.parse(await readFile(output, "utf8")) as RecordedLap[];
}

async function openReplay(browser: Browser, baseURL: string, { game, sessionId, lapId }: RecordedLap): Promise<Opening> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.goto(baseURL, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(SETTLE_MS);
    const lapRequests = new Set<string>();
    let bytes = 0;
    cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
      if (/\/api\/laps\/\d+\/(?:semantic-telemetry|replay-)/.test(request.url)) lapRequests.add(requestId);
    });
    cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => { if (lapRequests.has(requestId)) bytes += encodedDataLength; });
    await cdp.send("Network.enable");
    await page.addInitScript(() => {
      const stalls: number[] = [];
      Object.assign(window, { replayStalls: stalls });
      new PerformanceObserver((list) => stalls.push(...list.getEntries().map(({ duration }) => duration))).observe({ type: "longtask", buffered: true });
    });
    const reached = async (selector: string) => (await page.waitForFunction((target) => document.querySelector(target) && performance.now(), selector, { timeout: TIMEOUT_MS })).jsonValue();
    await page.goto(`${baseURL}/${getGame(game).routePrefix}/sessions/${sessionId}/replay/${lapId}`, { waitUntil: "commit" });
    const [usableMs, loadedMs, sceneMs] = await Promise.all([
      page.waitForFunction(() => {
        const timeline = document.querySelector<HTMLElement>("[data-spectate-playback]");
        if (!timeline) return false;
        const { loaded, time, waiting } = timeline.dataset;
        const underCursor = !loaded || loaded.split(" ").some((stretch) => {
          const [start, end] = stretch.split("-").map(Number);
          return start! <= Number(time) && Number(time) <= end!;
        });
        return waiting !== "true" && underCursor && performance.now();
      }, undefined, { timeout: TIMEOUT_MS }).then((handle) => handle.jsonValue()),
      // Builds that load the whole lap at once have no completion marker: there the timeline appears when everything is loaded.
      reached('[data-spectate-playback][data-lap-complete="true"], [data-spectate-playback]:not([data-lap-complete])'),
      reached('[data-scene-ready="true"]'),
    ]);
    const longestStallMs = await page.evaluate(() => Math.max(0, ...(window as unknown as { replayStalls: number[] }).replayStalls));
    return { usableMs: Number(usableMs), loadedMs: Number(loadedMs), sceneMs: Number(sceneMs), longestStallMs, megabytes: bytes / 1e6, requests: lapRequests.size };
  } finally {
    await context.close();
  }
}

const median = (samples: number[]) => samples.toSorted((a, b) => a - b)[samples.length >> 1]!;

initGameAdapters();
const directory = await mkdtemp(join(tmpdir(), "raceiq-test-data-replay-page-"));
const browser = await chromium.launch();
try {
  const laps = await recordLaps(directory);
  const samples = new Map<GameId, Opening[]>(laps.map(({ game }) => [game, []]));
  // The first pass is not counted: the app finishes its startup work on the new recordings during it.
  let accessReady = false;
  for (let run = 0; run <= runs; run++) {
    for (const lap of laps) {
      const server = await IsolatedServer.start(join(directory, "data"), accessReady ? { dashboardAccess: "older-release" } : {});
      accessReady = true;
      try {
        const opening = await openReplay(browser, server.baseURL, lap);
        if (run > 0) samples.get(lap.game)!.push(opening);
      } finally {
        await server.stop();
      }
    }
  }
  const rows = [...samples].map(([game, openings]) => {
    const pick = (key: keyof Opening) => openings.map((opening) => opening[key]);
    const usable = pick("usableMs");
    return {
      game, "usable ms": Math.round(median(usable)), "usable range": `${Math.round(Math.min(...usable))}-${Math.round(Math.max(...usable))}`,
      "loaded ms": Math.round(median(pick("loadedMs"))), "scene ms": Math.round(median(pick("sceneMs"))), "longest stall ms": Math.round(median(pick("longestStallMs"))),
      MB: Math.round(median(pick("megabytes")) * 10) / 10, requests: median(pick("requests")),
    };
  });
  console.table(rows);
  if (values.json) await writeFile(values.json, JSON.stringify({ cpu: cpus()[0]?.model, threads: availableParallelism(), runs, browser: browser.version(), rows, samples: Object.fromEntries(samples) }, null, 2));
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}

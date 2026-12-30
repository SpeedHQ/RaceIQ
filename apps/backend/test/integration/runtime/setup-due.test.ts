import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ingestF1Laps } from "@raceiq/e2e-support/server/f1-laps";
import { startFixtureRelease } from "@raceiq/e2e-support/server/fixture-release";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import type { VersionInfo } from "@raceiq/shared/platform/runtime/version-info";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "raceiq-test-data-setup-"));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return folder;
}

/** `onboardingComplete` alone is what a release before 1.0.0 wrote. */
async function start(appVersion: string, onboardingComplete: boolean) {
  const release = await startFixtureRelease(temporaryFolder(), { lmu: { "data/tracks/fixture.track.svg": "<svg/>" } });
  cleanups.push(() => release.close());
  const server = await IsolatedServer.startFromSource(temporaryFolder(), {
    env: { ...release.env, HTTPS_PROXY: "http://127.0.0.1:9", RACEIQ_APP_VERSION: appVersion },
    onboardingComplete,
  });
  cleanups.push(() => server.stop());
  return { server, release };
}

async function setup(server: IsolatedServer) {
  const { onboardingComplete, setupDue } = await (await fetch(`${server.apiURL}/api/auth/status`)).json() as { onboardingComplete: boolean; setupDue: boolean };
  return { onboardingComplete, setupDue };
}

async function save(server: IsolatedServer, settings: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(`${server.apiURL}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) });
  expect(response.status).toBe(200);
  return await response.json() as Record<string, unknown>;
}

const shownPacks = async (server: IsolatedServer) => ((await (await fetch(`${server.apiURL}/api/version`)).json()) as VersionInfo).packs.map(({ gameId }) => gameId);

async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await delay(50);
  }
}

test("a driver from an earlier release completes setup once on 1.0.0, also after going back to that release", async () => {
  const { server, release } = await start("1.0.0", true);
  expect(await setup(server)).toEqual({ onboardingComplete: true, setupDue: true });
  expect(await shownPacks(server)).toEqual([]);

  expect(await save(server, { driverName: "Driver", setupVersion: "9.0.0" })).toMatchObject({ setupVersion: "" });
  await save(server, { gamesChosen: true, hiddenGames: KNOWN_GAME_IDS.filter((gameId) => gameId !== "lmu") });
  await until(async () => release.requests.length === 1, "the chosen game downloads before setup ends");
  await server.restart();
  expect((await setup(server)).setupDue).toBe(true);
  expect(await shownPacks(server)).toEqual(["lmu"]);

  expect(await save(server, { onboardingComplete: true })).toMatchObject({ setupVersion: "1.0.0", driverName: "Driver" });
  expect(await setup(server)).toEqual({ onboardingComplete: true, setupDue: false });

  const file = join(server.dataDir, "settings.json");
  const { setupVersion, gamesChosen, ...known } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  expect({ setupVersion, gamesChosen }).toEqual({ setupVersion: "1.0.0", gamesChosen: true });
  writeFileSync(file, JSON.stringify(known));
  await server.restart();
  expect((await setup(server)).setupDue).toBe(false);
  expect(await shownPacks(server)).toEqual(["lmu"]);
}, 120_000);

test("before 1.0.0 a finished setup is not due and counts as chosen games", async () => {
  const { server, release } = await start("0.30.0", true);
  expect(await setup(server)).toEqual({ onboardingComplete: true, setupDue: false });
  await until(async () => release.requests.length === 1, "the pack downloads");
}, 120_000);

test("laps are recorded while setup is due", async () => {
  const { server, release } = await start("1.0.0", false);
  expect(await setup(server)).toEqual({ onboardingComplete: false, setupDue: true });
  const laps = async () => (await (await fetch(`${server.apiURL}/api/laps?gameId=f1-2025`)).json()) as unknown[];

  await ingestF1Laps(server.udpPort, 3);

  await until(async () => (await laps()).length >= 2, "the laps are saved");
  expect((await (await fetch(`${server.apiURL}/api/sessions?gameId=f1-2025`)).json()) as unknown[]).toHaveLength(1);
  expect((await setup(server)).setupDue).toBe(true);
  expect([...release.requests, ...release.metadataRequests]).toEqual([]);
}, 120_000);

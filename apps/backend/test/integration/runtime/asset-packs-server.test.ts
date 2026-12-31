import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";
import { and, asc, eq, gt, max } from "drizzle-orm";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { client, db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { builtInCatalogFiles } from "@raceiq/e2e-support/server/catalog-pack";
import { startFixtureRelease, type FixtureRelease } from "@raceiq/e2e-support/server/fixture-release";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { initServerGameAdapters } from "../../../src/games/init";
import { recordEifelVisit } from "../../support/ac-evo-eifel-replay";
import { recordFmSession } from "../../support/driver-profile/fm-recording";

const MAP = "/api/lmu-assets/tracks/spa_2023.track.svg";
const MAP_FILE = "tracks/spa_2023.track.svg";
const NEW_MAP = '<svg xmlns="http://www.w3.org/2000/svg"><title>new</title></svg>';
const OLD_MAP = '<svg xmlns="http://www.w3.org/2000/svg"><title>old</title></svg>';
const IMAGE = "/game-images/acc/cars/acc-1.webp";
const IMAGE_FILE = "images/cars/acc-1.webp";
const AMS2_IMAGE = "/game-images/ams2/cars/1784396736.webp";
/** Nothing listens here, so the update check fails at once instead of contacting GitHub. */
const OFFLINE = { HTTPS_PROXY: "http://127.0.0.1:9" };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "raceiq-test-data-packs-"));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return folder;
}

async function release(content: Parameters<typeof startFixtureRelease>[1] = { lmu: { [MAP_FILE]: NEW_MAP } }): Promise<FixtureRelease> {
  const fixture = await startFixtureRelease(temporaryFolder(), content);
  cleanups.push(() => fixture.close());
  return fixture;
}

/** Starts before setup is finished, so nothing downloads until `show` chooses the games. */
async function start(env: Record<string, string>, dataDir = temporaryFolder()): Promise<IsolatedServer> {
  const server = await IsolatedServer.startFromSource(dataDir, { env: { ...OFFLINE, ...env }, onboardingComplete: false });
  cleanups.push(() => server.stop());
  return server;
}

async function show(server: IsolatedServer, ...games: GameId[]): Promise<void> {
  const response = await fetch(`${server.apiURL}/api/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ onboardingComplete: true, gamesChosen: true, hiddenGames: KNOWN_GAME_IDS.filter((gameId) => !games.includes(gameId)) }),
  });
  expect(response.status).toBe(200);
}

async function packs(server: IsolatedServer): Promise<GamePackStatus[]> {
  return ((await (await fetch(`${server.apiURL}/api/version`)).json()) as VersionInfo).packs;
}

async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await delay(50);
  }
}

const untilState = (server: IsolatedServer, gameId: GameId, state: GamePackStatus["state"]) =>
  until(async () => (await packs(server)).some((pack) => pack.gameId === gameId && pack.state === state), `${gameId} is ${state}`);

const map = async (server: IsolatedServer) => (await fetch(`${server.apiURL}${MAP}`)).text();
const zip = (gameId: GameId, version: string) => `raceiq-game-${gameId}-${version}.zip`;
const checkForUpdates = async (server: IsolatedServer) => expect((await fetch(`${server.apiURL}/api/update/check`, { method: "POST" })).status).toBe(200);
const packFolder = (server: IsolatedServer, ...path: string[]) => join(server.dataDir, "asset-packs", ...path);
const stageFolders = (server: IsolatedServer) => existsSync(packFolder(server)) ? readdirSync(packFolder(server)).filter((name) => name.startsWith(".")) : [];

function seedOlderPack(dataDir: string): void {
  const file = join(dataDir, "asset-packs", "lmu", "0.0.1", MAP_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, OLD_MAP);
}

test("a server without packs serves every track list and reports missing files as not cacheable", async () => {
  const fixture = await release({ lmu: { [MAP_FILE]: NEW_MAP }, acc: { [IMAGE_FILE]: "image" }, ams2: { "images/cars/1784396736.webp": "thumbnail" } });
  const server = await start(fixture.env);

  for (const gameId of KNOWN_GAME_IDS.filter((id) => id !== "gt7")) {
    const response = await fetch(`${server.apiURL}/api/tracks?gameId=${gameId}`, { headers: { "X-Game-Id": gameId } });
    expect(response.status, gameId).toBe(200);
    if (gameId === "lmu") expect(await response.json()).toContainEqual(expect.objectContaining({ id: "spa_2023/spawec", hasMap: false, mapUrl: null }));
  }
  const ams2Cars = await (await fetch(`${server.apiURL}/api/cars`, { headers: { "X-Game-Id": "ams2" } })).json();
  expect(ams2Cars).toContainEqual(expect.objectContaining({ id: "1784396736", imageUrl: AMS2_IMAGE }));
  for (const path of [IMAGE, MAP, AMS2_IMAGE]) {
    const response = await fetch(`${server.apiURL}${path}`);
    expect(response.status, path).toBe(404);
    expect(response.headers.get("cache-control"), path).toBe("no-store");
  }
  const routes = await (await fetch(`${server.apiURL}/api/ac-evo/free-roam/eifel/routes/time-attack`)).json() as { routes: unknown[] };
  expect(routes.routes.length).toBeGreaterThan(0);
  expect(fixture.requests).toEqual([]);

  await show(server, "acc");
  await untilState(server, "acc", "ready");
  expect(await (await fetch(`${server.apiURL}${IMAGE}`)).text()).toBe("image");

  await show(server, "ams2");
  await untilState(server, "ams2", "ready");
  expect(await (await fetch(`${server.apiURL}${AMS2_IMAGE}`)).text()).toBe("thumbnail");
}, 120_000);

test("hiding, showing and restarting never download an installed pack again", async () => {
  const fixture = await release();
  const server = await start(fixture.env);
  await show(server, "lmu");
  await untilState(server, "lmu", "ready");

  await show(server, "raceroom");
  expect(await packs(server)).toEqual([]);
  expect(await map(server)).toBe(NEW_MAP);
  await show(server, "lmu");
  await untilState(server, "lmu", "ready");
  await server.restart();
  await untilState(server, "lmu", "ready");

  expect(fixture.requests).toEqual([zip("lmu", fixture.version)]);
}, 120_000);

test("an older pack serves its map until the new one arrives in the same process", async () => {
  const fixture = await release();
  const finishDownload = fixture.hold("lmu");
  const dataDir = temporaryFolder();
  seedOlderPack(dataDir);
  const server = await start(fixture.env, dataDir);
  await show(server, "lmu");
  await untilState(server, "lmu", "downloading");
  expect((await packs(server))[0]!.usingOlderVersion).toBe(true);
  expect(await map(server)).toBe(OLD_MAP);

  finishDownload();
  await untilState(server, "lmu", "ready");
  expect(await map(server)).toBe(NEW_MAP);
  await server.restart();
  await until(() => !existsSync(packFolder(server, "lmu", "0.0.1")), "the older version is removed");
  expect(await map(server)).toBe(NEW_MAP);
}, 120_000);

test("a failed download keeps the older pack and Check for Updates retries it", async () => {
  const fixture = await release();
  const dataDir = temporaryFolder();
  seedOlderPack(dataDir);
  const server = await start(fixture.env, dataDir);

  fixture.deliver("lmu", "truncated");
  await show(server, "lmu");
  for (const [next, error] of [["corrupt", "invalid-archive"], ["missing", "invalid-archive"], ["dropped", "not-found"], ["good", "network"]] as const) {
    await until(async () => (await packs(server))[0]?.error === error, `the download fails with ${error}`);
    expect((await packs(server))[0]).toMatchObject({ state: "failed", usingOlderVersion: true });
    expect(existsSync(packFolder(server, "lmu", fixture.version))).toBe(false);
    expect(await map(server)).toBe(OLD_MAP);
    expect(stageFolders(server)).toEqual([]);
    fixture.deliver("lmu", next);
    await checkForUpdates(server);
  }

  await untilState(server, "lmu", "ready");
  expect(await map(server)).toBe(NEW_MAP);
  expect(fixture.requests).toHaveLength(3 + 3 + 1);
}, 120_000);

test("a pack with an entry outside its folders is refused", async () => {
  const fixture = await release({ lmu: { [MAP_FILE]: NEW_MAP, "../../evil.txt": "evil" } });
  const server = await start(fixture.env);
  await show(server, "lmu");
  await untilState(server, "lmu", "failed");

  expect((await packs(server))[0]!.error).toBe("invalid-archive");
  expect(existsSync(packFolder(server, "lmu", fixture.version))).toBe(false);
  expect(existsSync(packFolder(server, "evil.txt"))).toBe(false);
  expect(stageFolders(server)).toEqual([]);
}, 120_000);

test("hiding a game stops its download and leaves nothing behind", async () => {
  const fixture = await release();
  const finishDownload = fixture.hold("lmu");
  cleanups.push(finishDownload);
  const server = await start(fixture.env);
  await show(server, "lmu");
  await untilState(server, "lmu", "downloading");
  await until(() => fixture.requests.length === 1, "the release gets the request");

  await show(server, "raceroom");
  await until(() => fixture.closedEarly.includes(zip("lmu", fixture.version)), "the connection closes");
  expect(await packs(server)).toEqual([]);
  await until(() => stageFolders(server).length === 0, "the stage folder is removed");
  expect(existsSync(packFolder(server, "lmu", fixture.version))).toBe(false);
}, 120_000);

test("a killed download leaves no pack and restarts on the next start", async () => {
  const fixture = await release();
  const finishDownload = fixture.hold("lmu");
  cleanups.push(finishDownload);
  const server = await start(fixture.env);
  await show(server, "lmu");
  await until(() => fixture.requests.length === 1 && stageFolders(server).length === 1, "the download has started");

  await server.crash();
  expect(existsSync(packFolder(server, "lmu"))).toBe(false);
  finishDownload();
  await server.restart();
  await untilState(server, "lmu", "ready");

  expect(await map(server)).toBe(NEW_MAP);
  await until(() => stageFolders(server).length === 0, "the stage folders are removed");
}, 120_000);

test("only a release that changes a game's content downloads its pack, and an open page keeps its images", async () => {
  const removedImage = "/game-images/acc/cars/acc-2.webp";
  const fixture = await release({ lmu: { [MAP_FILE]: NEW_MAP }, acc: { [IMAGE_FILE]: "first", "images/cars/acc-2.webp": "removed later" } });
  const server = await start(fixture.env);
  await show(server, "lmu", "acc");
  await untilState(server, "lmu", "ready");
  await untilState(server, "acc", "ready");
  const installed = [zip("lmu", "1.0.0"), zip("acc", "1.0.0")].sort();
  expect(fixture.requests.toSorted()).toEqual(installed);

  const appVersion = process.env.RACEIQ_APP_VERSION;
  cleanups.push(() => {
    if (appVersion === undefined) delete process.env.RACEIQ_APP_VERSION;
    else process.env.RACEIQ_APP_VERSION = appVersion;
  });
  process.env.RACEIQ_APP_VERSION = "1.1.0";
  const checksOf = (gameId: GameId) => fixture.metadataRequests.filter((name) => name.includes(`raceiq-game-${gameId}-`)).length;
  await server.restart();
  await until(() => checksOf("lmu") === 2 && checksOf("acc") === 2, "the new app version has checked both packs");

  fixture.publish("1.1.0", { acc: { [IMAGE_FILE]: "second" } });
  await checkForUpdates(server);
  const image = async (path: string) => (await fetch(`${server.apiURL}${path}`)).text();
  await until(async () => (await image(IMAGE)) === "second", "the changed pack is installed");
  await until(() => checksOf("lmu") === 3, "the unchanged game is checked");
  await untilState(server, "lmu", "ready");
  expect(fixture.requests).toHaveLength(3);
  expect(fixture.requests[2]).toBe(zip("acc", "1.1.0"));
  expect(existsSync(packFolder(server, "lmu", "1.0.0"))).toBe(true);
  expect(await image(removedImage)).toBe("removed later");

  await server.restart();
  await until(() => !existsSync(packFolder(server, "acc", "1.0.0")), "the replaced pack is removed");
  expect(await image(IMAGE)).toBe("second");
  expect((await fetch(`${server.apiURL}${removedImage}`)).status).toBe(404);
}, 120_000);

test("a damaged release and a release of another major version leave the installed pack in use", async () => {
  const fixture = await release({ lmu: { [MAP_FILE]: OLD_MAP } });
  const server = await start(fixture.env);
  await show(server, "lmu");
  await untilState(server, "lmu", "ready");

  fixture.publish("1.1.0", { lmu: { [MAP_FILE]: NEW_MAP } });
  fixture.deliver("lmu", "corrupt");
  await checkForUpdates(server);
  await untilState(server, "lmu", "failed");
  expect((await packs(server))[0]).toMatchObject({ error: "invalid-archive", usingOlderVersion: true });
  expect(await map(server)).toBe(OLD_MAP);

  fixture.publish("2.0.0", { lmu: { [MAP_FILE]: NEW_MAP } });
  await checkForUpdates(server);
  await untilState(server, "lmu", "ready");
  expect(await map(server)).toBe(OLD_MAP);
  expect(fixture.requests).toEqual([zip("lmu", "1.0.0"), zip("lmu", "1.1.0")]);
  expect(fixture.metadataRequests.filter((name) => name.includes("2.0.0"))).toEqual([]);
}, 120_000);

test("a pack that cannot be written shows its error while other games install", async () => {
  const fixture = await release({ lmu: { [MAP_FILE]: NEW_MAP }, acc: { [IMAGE_FILE]: "image" } });
  const dataDir = temporaryFolder();
  mkdirSync(join(dataDir, "asset-packs"));
  writeFileSync(join(dataDir, "asset-packs", "lmu"), "a file where the game folder belongs");
  const server = await start(fixture.env, dataDir);
  await show(server, "lmu", "acc");
  await untilState(server, "lmu", "failed");
  await untilState(server, "acc", "ready");

  expect((await packs(server)).find(({ gameId }) => gameId === "lmu")!.error).toBe("disk");
  expect(stageFolders(server)).toEqual([]);
}, 120_000);

/** Copies a session that this test recorded into the server's own database and folder. */
async function copySession(server: IsolatedServer, { sessionId, rawFile }: { sessionId: number; rawFile: string }, sessionOverrides: Record<string, number | null> = {}): Promise<void> {
  const recordedDir = resolveDataDir();
  // A bundled recording keeps its frames in files beside the manifest that the session points to.
  const source = basename(rawFile) === "capture-manifest.json" ? dirname(rawFile) : rawFile;
  cpSync(source, join(server.dataDir, relative(recordedDir, source)), { recursive: true });
  for (const [table, key] of [["sessions", "id"], ["laps", "session_id"]] as const) {
    const { columns, rows } = await client.execute({ sql: `SELECT * FROM ${table} WHERE ${key} = ?`, args: [sessionId] });
    for (const row of rows) {
      const values = columns.map((column) => {
        const value = table === "sessions" && column in sessionOverrides ? sessionOverrides[column] ?? null : row[column] as string | number | null;
        return typeof value === "string" && value.startsWith(recordedDir) ? join(server.dataDir, relative(recordedDir, value)) : value;
      });
      await server.databaseStatement(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, values, true);
    }
  }
}

/** Positions four metres beyond the right track edge, away from the pit lane, where wheels may leave the track. */
function pathOffTrack(trackId: string, frames: number): Point[] {
  const boundary = resolveTrackBoundaryReference("fm-2023", trackId);
  if (boundary.source !== "track-data") throw new Error(`No boundaries for FM track ${trackId}`);
  const { leftEdge, rightEdge, pitLane } = boundary.corridor;
  return rightEdge.flatMap((right, index) => {
    const left = leftEdge[index];
    const width = left ? Math.hypot(right.x - left.x, right.z - left.z) : 0;
    if (!left || width === 0) return [];
    const point = { x: right.x + (4 * (right.x - left.x)) / width, z: right.z + (4 * (right.z - left.z)) / width };
    return pitLane?.some((pit) => Math.hypot(pit.x - point.x, pit.z - point.z) < 20) ? [] : [point];
  }).slice(0, frames);
}

test("a lap driven before its pack arrives keeps no incomplete analysis and is analysed once the pack is there", async () => {
  initServerGameAdapters();
  const track = "tracks/daytona-840.track.svg";
  const svg = await Bun.file(join(import.meta.dir, "../../../../../packages/game-fm-2023/assets/tracks/daytona-840.track.svg")).text();
  const fixture = await release({ "fm-2023": { [track]: svg } });
  const server = await start(fixture.env);
  const path = pathOffTrack("840", 60);
  expect(path).toHaveLength(60);
  const session = await recordFmSession([{ frames: 60, coastFrames: 60, path }, { frames: 60, coastFrames: 60, path }], "840");
  cleanups.push(() => deleteSession(session.sessionId));
  await attributeSessionToSelf(session.sessionId);
  await copySession(server, session);
  const lapId = session.lapIds[0]!;
  const insights = async () => {
    const response = await fetch(`${server.apiURL}/api/laps/${lapId}/insights`, { headers: { "X-Game-Id": "fm-2023" } });
    expect(response.status).toBe(200);
    return (await response.json() as { insights: { id: string }[] }).insights.map(({ id }) => id);
  };
  const stored = () => server.databaseStatement("SELECT lap_id FROM lap_metrics WHERE lap_id = ?", [lapId]);
  const post = async <T>(route: string, body: unknown): Promise<T> => {
    const response = await fetch(`${server.apiURL}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect(response.ok, route).toBe(true);
    return await response.json() as T;
  };
  const experiment = await post<{ id: number }>("/api/experiments", { gameId: "fm-2023", name: "Pack test", carId: "1", trackId: "840" });
  await post(`/api/experiments/${experiment.id}/import-laps`, { lapIds: session.lapIds });
  const lineSpread = async () => (await (await fetch(`${server.apiURL}/api/experiments/${experiment.id}/line-spread`)).json()) as { fracs: number[] };
  const storedSpreads = () => server.databaseStatement("SELECT experiment_id FROM line_spread_cache");
  const dashboard = async () => ((await server.databaseStatement("SELECT capture_revision, track_length_meters, distance_meters FROM dashboard_session_summaries WHERE session_id = ?", [session.sessionId])) as { capture_revision: string | null; track_length_meters: number | null; distance_meters: number | null }[])[0];
  const outline = async () => (await fetch(`${server.apiURL}/api/tracks?gameId=fm-2023`)).json() as Promise<{ id: string; hasOutline: boolean }[]>;

  const before = await insights();
  expect(before).toContain("driving-coasting");
  expect(before).not.toContain("driving-wheels-off-track");
  expect(await stored()).toEqual([]);
  expect((await lineSpread()).fracs.length).toBeGreaterThan(0);
  expect(await storedSpreads()).toEqual([]);
  await until(async () => Boolean((await dashboard())?.capture_revision), "the dashboard has read the capture");
  expect(await dashboard()).toMatchObject({ track_length_meters: null, distance_meters: null });
  expect(await outline()).toContainEqual(expect.objectContaining({ id: "840", hasOutline: false }));

  await show(server, "fm-2023");
  await untilState(server, "fm-2023", "ready");

  expect(await insights()).toContain("driving-wheels-off-track");
  expect(await stored()).toEqual([{ lap_id: lapId }]);
  expect((await lineSpread()).fracs.length).toBeGreaterThan(0);
  expect(await storedSpreads()).toEqual([{ experiment_id: experiment.id }]);
  await until(async () => ((await dashboard())?.track_length_meters ?? 0) > 1000, "the dashboard knows the track length");
  const { track_length_meters: length, distance_meters: distance } = (await dashboard())!;
  expect(distance).toBeCloseTo(2 * length!, 0);
  expect(await outline()).toContainEqual(expect.objectContaining({ id: "840", hasOutline: true }));
}, 120_000);

test("a free-roam run is matched to its route while the game's pack is missing", async () => {
  initServerGameAdapters();
  const fixture = await release({ "ac-evo": { "tracks/fixture.track.svg": "<svg/>" } });
  const server = await start(fixture.env);
  const latest = await db.select({ id: max(sessions.id) }).from(sessions).get();
  const recordedSessions = () => db.select().from(sessions).where(and(eq(sessions.gameId, "ac-evo"), gt(sessions.id, latest?.id ?? 0))).all();
  cleanups.push(async () => {
    for (const { id } of await recordedSessions()) await deleteSession(id);
  });
  await recordEifelVisit();
  const [session] = await recordedSessions();
  // Without a native origin the deleted lap is not a protected original, so the replay may re-create it.
  await copySession(server, { sessionId: session!.id, rawFile: session!.rawFile! }, { native_capture_origin: 0, original_activity_id: null, original_source_revision: null });

  // Without the finished lap and its detector version the server has to detect the lap and its run itself.
  const recordedLaps = await db.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, session!.id)).orderBy(asc(laps.lapNumber)).all();
  expect(recordedLaps).toHaveLength(2);
  await server.databaseStatement("DELETE FROM laps WHERE id = ?", [recordedLaps[1]!.id], true);
  await server.databaseStatement("UPDATE sessions SET lap_detector_version = NULL WHERE id = ?", [session!.id], true);
  const reprocessed = await fetch(`${server.apiURL}/api/sessions/${session!.id}/reprocess`, { method: "POST" });
  expect(reprocessed.status).toBe(200);
  expect(await reprocessed.json()).toMatchObject({ strategy: "replace" });

  const { routes } = await (await fetch(`${server.apiURL}/api/ac-evo/free-roam/eifel/routes/time-attack`)).json() as { routes: { id: string; runCount: number }[] };
  expect(routes.filter(({ runCount }) => runCount > 0)).toEqual([expect.objectContaining({ id: "ta_verborgene_strecke", runCount: 1 })]);
  expect(fixture.requests).toEqual([]);
}, 180_000);

test("an iRacing map follows the installed pack and is not hidden by a worse copy in the user's folder", async () => {
  const file = "tracks/352.track.svg";
  const current = await Bun.file(join(import.meta.dir, "../../../../../packages/game-iracing/assets/tracks/352.track.svg")).text();
  const fixture = await release({ iracing: { [file]: current } });
  const finishDownload = fixture.hold("iracing");
  const dataDir = temporaryFolder();
  const seed = (path: string, content: string) => {
    mkdirSync(dirname(join(dataDir, path)), { recursive: true });
    writeFileSync(join(dataDir, path), content);
  };
  seed(join("asset-packs", "iracing", "0.0.1", file), current.replace("Sam Posey Straight", "Older Straight"));
  seed(join("userdata", "iracing", "official-svg", "352.track.svg"), current.replace('data-start-finish-aligned="true"', 'data-start-finish-aligned="false"'));
  const server = await start(fixture.env, dataDir);
  const outline = async () => {
    const response = await fetch(`${server.apiURL}/api/track-outline/352?gameId=iracing`, { headers: { "X-Game-Id": "iracing" } });
    expect(response.status).toBe(200);
    const { labels, startFinishAligned } = await response.json() as { labels: { text: string }[]; startFinishAligned: boolean };
    return { labels: labels.map(({ text }) => text), startFinishAligned };
  };

  await show(server, "iracing");
  await untilState(server, "iracing", "downloading");
  const older = await outline();
  expect(older.labels).toContain("Older Straight");
  expect(older.startFinishAligned).toBe(true);

  finishDownload();
  await untilState(server, "iracing", "ready");
  const installed = await outline();
  expect(installed.labels).toContain("Sam Posey Straight");
  expect(installed.labels).not.toContain("Older Straight");
  expect(installed.startFinishAligned).toBe(true);
}, 120_000);

test("a build without a manifest lists no packs and serves its own files", async () => {
  const fixture = await release();
  const server = await start({ RACEIQ_ASSET_PACK_BASE_URL: fixture.env.RACEIQ_ASSET_PACK_BASE_URL! });
  await show(server, "lmu");

  expect(await packs(server)).toEqual([]);
  expect((await fetch(`${server.apiURL}${MAP}`)).status).toBe(200);
  expect(existsSync(packFolder(server))).toBe(false);
  expect(fixture.requests).toEqual([]);
}, 120_000);

const SPA_CORNER = "t1";

/** What the server answers about ACC's Mercedes and Spa. */
async function accData(server: IsolatedServer) {
  const data = await (await fetch(`${server.apiURL}/api/game-data/acc`)).json() as { contentVersion: string | null; cars: { id: string; name: string }[]; tracks: { id: string; name: string }[] };
  const { segments } = await (await fetch(`${server.apiURL}/api/track-sectors/6?gameId=acc`)).json() as { segments: { startFrac: number }[] };
  return {
    version: data.contentVersion,
    car: data.cars.find(({ id }) => id === "1")?.name,
    track: data.tracks.find(({ id }) => id === "6")?.name,
    corner: segments.map(({ startFrac }) => startFrac),
  };
}

function editedAccCatalog(suffix: string, cornerStart: number): Record<string, string> {
  const files = builtInCatalogFiles("acc");
  files["cars.csv"] = files["cars.csv"]!.replace("Mercedes-AMG GT3 2015", `Mercedes ${suffix}`);
  files["tracks.csv"] = files["tracks.csv"]!.replace("6,Spa-Francorchamps,", `6,Spa ${suffix},`);
  const geometry = JSON.parse(files["tracks/spa-segments.json"]!) as { segments: { key: string; startFrac: number }[] };
  geometry.segments.find(({ key }) => key === SPA_CORNER)!.startFrac = cornerStart;
  files["tracks/spa-segments.json"] = JSON.stringify(geometry);
  return files;
}

const installed = (server: IsolatedServer, version: string) => until(() => existsSync(packFolder(server, "acc", version)), `acc ${version} is installed`);

test("a renamed car, a renamed track and a moved corner apply after a restart, and a broken catalog falls back to the built-in one", async () => {
  const fixture = await release({ acc: editedAccCatalog("Renamed", 0.031) });
  const server = await start(fixture.env);
  const builtIn = await accData(server);
  expect(builtIn).toMatchObject({ version: null, car: "Mercedes-AMG GT3 2015", track: "Spa-Francorchamps - GP" });
  expect(builtIn.corner).not.toContain(0.031);

  await show(server, "acc");
  await untilState(server, "acc", "ready");
  expect(await accData(server)).toEqual(builtIn);

  await server.restart();
  const renamed = await accData(server);
  expect(renamed).toMatchObject({ version: fixture.version, car: "Mercedes Renamed", track: "Spa Renamed - GP" });
  expect(renamed.corner).toContain(0.031);

  const broken = editedAccCatalog("Broken", 0.032);
  broken["tracks/spa-segments.json"] = "{";
  fixture.publish("1.0.1", { acc: broken });
  await checkForUpdates(server);
  await installed(server, "1.0.1");
  expect(await accData(server)).toEqual(renamed);

  await server.restart();
  expect(await accData(server)).toEqual(builtIn);
}, 180_000);

test("the catalog in use survives two updates in one run", async () => {
  const fixture = await release({ acc: editedAccCatalog("First", 0.031) });
  const server = await start(fixture.env);
  await show(server, "acc");
  await untilState(server, "acc", "ready");
  await server.restart();

  for (const version of ["1.0.1", "1.0.2"]) {
    fixture.publish(version, { acc: editedAccCatalog(version, 0.032) });
    await checkForUpdates(server);
    await installed(server, version);
    await untilState(server, "acc", "ready");
  }
  // Spa's corners are read only now, after both updates.
  const inUse = await accData(server);
  expect(inUse).toMatchObject({ version: fixture.version, car: "Mercedes First", track: "Spa First - GP" });
  expect(inUse.corner).toContain(0.031);

  await server.restart();
  expect(await accData(server)).toMatchObject({ version: "1.0.2", car: "Mercedes 1.0.2" });
}, 180_000);

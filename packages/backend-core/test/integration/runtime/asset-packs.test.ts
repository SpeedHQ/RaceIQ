import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../../archive/bounded-unzip";
import { createAssetPackService } from "../../../runtime/asset-packs/service";

const zip = await createZip({ "data/tracks/a.track.svg": "<svg/>" });
const manifest = {
  schemaVersion: 1 as const,
  version: "1.0.0",
  packs: [{ gameId: "lmu" as const, file: "lmu-pack.zip", bytes: zip.byteLength, unpackedBytes: 6, entries: 1, sha256: createHash("sha256").update(zip).digest("hex") }],
};

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "raceiq-pack-install-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function createService(respond: () => Response = () => new Response(zip), onInstalled: (gameId: string) => void = () => {}) {
  const requests: string[] = [];
  let installed = 0;
  const service = createAssetPackService({
    manifest, root,
    games: () => ["acc", "lmu"],
    settings: () => ({ hiddenGames: [], onboardingComplete: true }),
    broadcast: () => {},
    onInstalled: (gameId) => { installed++; onInstalled(gameId); },
    baseUrl: "http://release.test",
    fetchImpl: async (url) => { requests.push(url); return respond(); },
    firstRetryDelayMs: 1,
  });
  return { service, requests, installed: () => installed };
}

test("a folder that cannot be written reports a disk error, leaves no stage folder and waits for the next check", async () => {
  writeFileSync(join(root, "lmu"), "a file where the game folder belongs");
  const { service, requests, installed } = createService();

  await service.reconcile();

  expect(service.statuses()).toEqual([{ gameId: "lmu", state: "failed", progress: null, error: "disk", usingOlderVersion: false }]);
  expect(readdirSync(root)).toEqual(["lmu"]);
  expect(requests).toEqual(["http://release.test/lmu-pack.zip"]);
  expect(installed()).toBe(0);

  rmSync(join(root, "lmu"));
  await service.reconcile();
  expect(service.statuses()[0]!.state).toBe("ready");
  expect(readFileSync(join(root, "lmu", "1.0.0", "data", "tracks", "a.track.svg"), "utf8")).toBe("<svg/>");
  expect(installed()).toBe(1);
});

test("a finished install is reported before the stage folder is removed, so hiding the game then loses nothing", async () => {
  const folders: string[][] = [];
  const { service, installed } = createService(undefined, (gameId) => {
    expect(existsSync(join(root, gameId, "1.0.0"))).toBe(true);
    folders.push(readdirSync(root).filter((name) => name.startsWith(".stage-")));
  });

  await service.reconcile();

  expect(installed()).toBe(1);
  expect(folders).toEqual([[expect.any(String)]]);
});

test("a stage folder from a killed process is removed", async () => {
  mkdirSync(join(root, ".stage-killed", "content"), { recursive: true });
  const { service } = createService();

  await service.reconcile();

  expect(existsSync(join(root, ".stage-killed"))).toBe(false);
  expect(readdirSync(root)).toEqual(["lmu"]);
});

test("a server error is retried twice before the download fails", async () => {
  const { service, requests } = createService(() => new Response(null, { status: 503 }));

  await service.reconcile();

  expect(requests).toHaveLength(3);
  expect(service.statuses()[0]).toMatchObject({ state: "failed", error: "network" });
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSettingsRoutes } from "../../server";

const directory = process.env.DATA_DIR ?? "./data";
const path = join(directory, "settings.json");
let original: string | null;

beforeEach(() => {
  mkdirSync(directory, { recursive: true });
  original = existsSync(path) ? readFileSync(path, "utf-8") : null;
});
afterEach(() => {
  if (original === null) rmSync(path, { force: true });
  else writeFileSync(path, original);
});

const routes = () => createSettingsRoutes({
  udpListener: { receiving: false, packetsPerSec: 0, droppedPackets: 0, port: 5301, async restart() {} },
  chatGptAccounts: null,
  isTrustedLocalRequest: () => true,
  hasDirectLocalAiAccess: () => true,
  checkAutomaticLiveEngineerVoicePackUpdate: async () => undefined,
});

test("units and display rates reach the settings file and are read back by a new server", async () => {
  const changed = { unit: "imperial", temperatureUnit: "F", wsRefreshRate: "30", renderFpsCap: 45 };
  const saved = await routes().request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changed) });
  expect(saved.status).toBe(200);
  expect(JSON.parse(readFileSync(path, "utf-8"))).toMatchObject(changed);
  expect(await (await routes().request("/api/settings")).json()).toMatchObject(changed);
});

import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import type { ServerWebSocket } from "bun";
import { GRAPHICS_EVO, PHYSICS, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { setAcEvoReader } from "../../../src/runtime/live-readers";
import { acEvoRoutes } from "../../../src/routes/games/ac-evo";
import { replayRoutes } from "../../../src/routes/dev/replay-routes";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const FM_RECORDING = "fm-2023-2026-04-09T21-55-03-186Z";
const ReplayResponseSchema = z.object({
  ok: z.literal(true),
  recordingName: z.string(),
  replayedPacketCount: z.number().int().positive(),
});

describe("POST /api/dev/replay/:recordingName", () => {
  const replay = (name: string, query: string) => replayRoutes.request(`/api/dev/replay/${name}?${query}`, { method: "POST" });

  test("replays a committed recording within the requested packet budget", async () => {
    const response = await replay(FM_RECORDING, "packets=240&intervalMs=0");
    expect(response.status).toBe(200);
    const payload = ReplayResponseSchema.parse(await response.json());
    expect(payload.recordingName).toBe(FM_RECORDING);
    expect(payload.replayedPacketCount).toBeGreaterThan(1);
    expect(payload.replayedPacketCount).toBeLessThanOrEqual(240);

    const small = ReplayResponseSchema.parse(await (await replay(FM_RECORDING, "packets=120&intervalMs=0")).json());
    expect(small.replayedPacketCount).toBeLessThanOrEqual(120);
  });

  test("clamps oversized packet requests and rejects unknown recordings", async () => {
    const clamped = ReplayResponseSchema.parse(await (await replay(FM_RECORDING, "packets=100000&intervalMs=0")).json());
    expect(clamped.replayedPacketCount).toBeLessThanOrEqual(600);

    const missing = await replay("fm-2023-does-not-exist", "intervalMs=0");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Recording not found" });
  });

  // F1 is covered by the live worker's UDP tests.
  test.each([
    ["fm-2023", FM_RECORDING],
    ["acc", "acc-2026-04-23T16-42-16-158Z"],
    ["ac-evo", "session-ac-evo-mid-2026-04-21T20-24-34-810Z"],
    ["iracing", "iracing-daytona-am-vantage-gt3-pit"],
  ] as const)("%s sends clients moving semantic frames and raw packets", async (gameId, recording) => {
    const published = spyOn(wsManager, "publishTelemetry");
    const raw = spyOn(wsManager, "stageDevTelemetry");
    try {
      expect((await replay(recording, "packets=240&intervalMs=0")).status).toBe(200);
      const definitions = published.mock.calls.flatMap(([{ schema }]) => schema ? [schema] : []).at(-1)!;
      expect(definitions.simulator).toBe(gameId);
      const lapTimeAt = definitions.definitions.findIndex(({ semanticId }) => semanticId === "timing.current-lap");
      expect(lapTimeAt).toBeGreaterThanOrEqual(0);
      const shown = new Set(published.mock.calls.flatMap(([{ frame }]) => frame ? [frame.values[lapTimeAt]] : []));
      expect(shown.size).toBeGreaterThan(1);
      const packets = raw.mock.calls.map(([packet]) => packet);
      expect(packets.every((packet) => packet.gameId === gameId)).toBe(true);
      expect(new Set(packets.map(({ CurrentLap }) => CurrentLap)).size).toBeGreaterThan(1);
    } finally {
      mock.restore();
    }
  }, 60_000);
});

test("POST /api/dev/disconnect closes every client as a server restart would", async () => {
  const closed: unknown[][] = [];
  const clients = [1, 2].map(() => ({
    data: { createdAt: Date.now(), devTelemetrySubscribed: false } satisfies WSData, send: () => {}, close: (...reason: unknown[]) => { closed.push(reason); },
  }) as unknown as ServerWebSocket<WSData>);
  for (const client of clients) wsManager.addClient(client);
  try {
    const response = await replayRoutes.request("/api/dev/disconnect", { method: "POST" });
    expect(await response.json()).toEqual({ ok: true, disconnectedClients: 2 });
    expect(closed).toEqual([[1012, "Server restart simulation"], [1012, "Server restart simulation"]]);
  } finally {
    for (const client of clients) wsManager.removeClient(client);
  }
});

describe("developer recording APIs for empty and missing recordings", () => {
  const scratch: string[] = [];
  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("empty artifacts yield empty packets and laps, svg 400, and missing recordings 404", () => {
    const appRoot = mkdtempSync(join(tmpdir(), "raceiq-dev-recording-"));
    scratch.push(appRoot);
    const sessions = join(appRoot, "packages/test-fixtures/artifacts/sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "fm-2023-empty.bin"), Buffer.alloc(0));
    const routes = resolve(import.meta.dir, "../../../src/routes/dev/recording-routes");
    const init = resolve(import.meta.dir, "../../../src/games/init");
    const catalogs = Bun.resolveSync("@raceiq/game-catalogs/games/init", import.meta.dir);
    const script = join(appRoot, "probe.ts");
    writeFileSync(script, `
import { initGameAdapters } from ${JSON.stringify(catalogs)};
import { initServerGameAdapters } from ${JSON.stringify(init)};
import { recordingRoutes, recordingPacketRoutes } from ${JSON.stringify(routes)};
initGameAdapters();
initServerGameAdapters();
async function get(app, path) {
  const response = await app.request(path);
  return { status: response.status, body: await response.json().catch(() => null) };
}
console.log(JSON.stringify({
  files: await get(recordingRoutes, "/api/dev/e2e-files"),
  packets: await get(recordingPacketRoutes, "/api/dev/e2e-packets/fm-2023-empty"),
  laps: await get(recordingRoutes, "/api/dev/e2e-laps/fm-2023-empty"),
  svg: await get(recordingRoutes, "/api/dev/e2e-svg/fm-2023-empty"),
  missing: await get(recordingPacketRoutes, "/api/dev/e2e-packets/fm-2023-does-not-exist"),
}));
`);
    const run = Bun.spawnSync([process.execPath, script], { cwd: resolve(import.meta.dir, "../../.."), env: { ...process.env, RACEIQ_APP_ROOT: appRoot } });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const out = JSON.parse(run.stdout.toString().trim().split("\n").at(-1)!) as Record<string, { status: number; body: unknown }>;
    expect((out.files!.body as { files: { name: string }[] }).files.map((file) => file.name)).toEqual(["fm-2023-empty"]);
    expect(out.packets).toEqual({ status: 200, body: { packetCount: 0, packets: [] } });
    expect(out.laps).toEqual({ status: 200, body: { laps: [], totalPackets: 0 } });
    expect(out.svg!.status).toBe(400);
    expect(out.svg!.body).toMatchObject({ error: "Failed to parse any packets from recording" });
    expect(out.missing).toEqual({ status: 404, body: { error: "Recording not found" } });
  });
});

describe("AC Evo native inspection APIs", () => {
  afterEach(() => setAcEvoReader(null));
  const get = (endpoint: string) => acEvoRoutes.request(`/api/ac-evo/debug/${endpoint}`);

  test.each(["raw", "hex", "verify"])("%s reports 503 while the game is not connected", async (endpoint) => {
    setAcEvoReader(null);
    const response = await get(endpoint);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("AC Evo") });
  });

  test("decodes connected shared-memory pages for raw, hex and verify", async () => {
    const physics = Buffer.alloc(PHYSICS.SIZE);
    physics.writeFloatLE(123.5, PHYSICS.speedKmh.offset);
    setAcEvoReader({
      getDebugBuffers: () => ({ physics, graphics: Buffer.alloc(GRAPHICS_EVO.SIZE), staticData: Buffer.alloc(STATIC_EVO.SIZE) }),
    } as unknown as AcEvoSharedMemoryReader);

    const raw = await (await get("raw")).json() as { sizes: { physics: number }; physics: { speedKmh: number } };
    expect(raw.sizes.physics).toBe(PHYSICS.SIZE);
    expect(raw.physics.speedKmh).toBeCloseTo(123.5, 3);

    const hex = await (await get("hex")).json() as { physics: string; graphics: string; staticData: string };
    expect(Buffer.from(hex.physics, "base64")).toHaveLength(PHYSICS.SIZE);
    expect(typeof hex.graphics).toBe("string");
    expect(typeof hex.staticData).toBe("string");

    const verify = await (await get("verify")).json() as { physics: Record<string, unknown>[]; graphics: unknown[]; static: unknown[] };
    expect(verify.graphics.length).toBeGreaterThan(0);
    expect(verify.static.length).toBeGreaterThan(0);
    expect(verify.physics.find((row) => row.field === "speedKmh")).toMatchObject({ offset: PHYSICS.speedKmh.offset, value: expect.closeTo(123.5, 3) });
  });
});

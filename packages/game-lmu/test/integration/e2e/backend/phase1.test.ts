import { describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { LMU_FORECAST_NODES, type LmuForecast } from "@raceiq/shared/telemetry/lmu-rest-channels";
import { LmuSupplementalRest } from "@raceiq/game-lmu/test-support/supplemental-rest";
import { normalizeLMUSourceFrame } from "@raceiq/game-lmu/normalizer";
import { encodeLMUSourceFrame, decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { encodeLmuContext, decodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { playerMemory } from "../../../support/player-memory";

describe("LMU Phase 1 player pipeline", () => {

  test("acquires REST independently, preserves unchanged source time, reports errors, and rejects old-generation completions", async () => {
    let mode: "ok" | "error" | "malformed" | "delayed" = "ok";
    let now = 1000;
    let release: (() => void) | undefined;
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => { started = resolve; });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const path = new URL(req.url).pathname;
      if (mode === "delayed" && path.includes("RepairAndRefuel")) {
        started();
        await new Promise<void>((resolve) => { release = resolve; });
      }
      if (mode === "error") return new Response("failed", { status: 503 });
      if (mode === "malformed") return new Response("not JSON");
      if (path === "/rest/sessions") return Response.json({ SESSSET_race_timescale: { currentValue: 2 }, SESSSET_private_qual: { currentValue: 0 } });
      if (path.includes("RepairAndRefuel")) return Response.json({ wearables: { body: { aero: 0 }, brakes: [0.1, 0.2, 0.3, 0.4], suspension: [0, 0, 0, 0] }, fuelInfo: { maxVirtualEnergy: 123 } });
      if (path.includes("getPlayerGarageData")) return Response.json({ VM_STEER_LOCK: { stringValue: "16.5 deg" } });
      return Response.json({});
    } });
    const poller = new LmuSupplementalRest({ baseUrl: `http://127.0.0.1:${server.port}`, now: () => now, timeoutMs: 1000 });
    const sample = (id: string) => poller.snapshot().find((entry) => entry.semanticId === id)!;
    try {
      poller.activate({ sessionKey: "first", vehicleId: 42 });
      await poller.refresh();
      expect(sample("lmu.rest.session.private-qualifying").observation.value).toBe(false);
      const wire = encodeLmuContext({ schemaVersion: 1, key: { sessionKey: "first", captureSequence: "1", frameTime: { domain: "wall-clock", milliseconds: now } }, playerVehicleId: 42, status: "active", supplemental: poller.snapshot() });
      const malformedFreshness = structuredClone(wire);
      (malformedFreshness.supplemental[0]!.observation as unknown as Record<string, unknown>).freshness = ["fresh"];
      expect(decodeLmuContext(malformedFreshness)).toBeNull();
      expect(sample("lmu.rest.condition.aero").observation.value).toBe(0);
      expect(sample("lmu.rest.energy.capacity").observation).toMatchObject({ value: null, state: "not-applicable" });
      const original = sample("lmu.rest.condition.aero").observation.provenance;
      for (let index = 0; index < 4; index++) {
        now += 1001;
        await poller.refresh();
        expect(sample("lmu.rest.condition.aero").observation).toMatchObject({ state: "ok", value: 0 });
        expect(sample("lmu.rest.condition.aero").acquiredAt).toEqual({ domain: "wall-clock", milliseconds: now });
        expect(sample("lmu.rest.condition.aero").observation.provenance).toEqual(original);
      }
      now += 3000;
      expect(sample("lmu.rest.condition.aero").observation).toMatchObject({ state: "ok", value: 0 });
      now++;
      expect(sample("lmu.rest.condition.aero").observation).toMatchObject({ state: "stale", value: null });
      await poller.refresh();
      expect(sample("lmu.rest.condition.aero").observation).toMatchObject({ state: "ok", value: 0 });
      expect(sample("lmu.rest.condition.aero").observation.provenance).toEqual(original);
      const lastSuccessfulAcquisition = sample("lmu.rest.condition.aero").acquiredAt;
      mode = "error";
      now += 1001;
      await poller.refresh();
      expect(sample("lmu.rest.condition.aero").observation.state).toBe("error");
      expect(sample("lmu.rest.condition.aero").observation.provenance).toEqual(original);
      expect(sample("lmu.rest.condition.aero").acquiredAt).toEqual(lastSuccessfulAcquisition);
      mode = "malformed";
      now += 1001;
      await poller.refresh();
      expect(sample("lmu.rest.condition.aero").observation.state).toBe("invalid");
      mode = "delayed";
      now += 1001;
      const pending = poller.refresh();
      await requestStarted;
      poller.stop();
      mode = "ok";
      release?.();
      poller.activate({ sessionKey: "second", vehicleId: 84 });
      await poller.refresh();
      await pending;
      expect(poller.snapshot().every((entry) => entry.sessionKey === "second" && (entry.vehicleId === null || entry.vehicleId === 84))).toBe(true);
    } finally { poller.stop(); release?.(); await server.stop(true); }
  });

  test("cancels response bodies rejected by status and declared size", async () => {
    const closed = new Set<string>();
    let allClosed!: () => void;
    const cancelled = new Promise<void>((resolve) => { allClosed = resolve; });
    // Bun.serve rewrites streamed Content-Length to chunked; Node preserves the rejected header.
    const server = createServer((req, res) => {
      const label = req.url?.endsWith("RepairAndRefuel") ? "status" : "length";
      req.socket.once("close", () => {
        closed.add(label);
        if (closed.has("status") && closed.has("length")) allClosed();
      });
      res.writeHead(label === "status" ? 503 : 200, label === "length" ? { "content-length": String(1024 * 1024 + 1) } : {});
      res.flushHeaders();
      res.write("{");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback server address");
    const poller = new LmuSupplementalRest({ baseUrl: `http://127.0.0.1:${address.port}`, timeoutMs: 1000 });
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      poller.activate({ sessionKey: "cancel", vehicleId: 42 });
      await poller.refresh();
      await Promise.race([cancelled, new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error("Rejected response bodies remained open")), 500);
      })]);
      expect(closed.has("status")).toBe(true);
      expect(closed.has("length")).toBe(true);
    } finally {
      clearTimeout(deadline);
      poller.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => { server.close(() => resolve()); });
    }
  });

  test("publishes malformed condition HTTP values as invalid and rejects malformed ok wire values", async () => {
    let malformed = true;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
      if (new URL(req.url).pathname.includes("RepairAndRefuel")) {
        return Response.json({ wearables: { body: { aero: malformed ? [0, 0, 0, 0] : 0 }, brakes: malformed ? 0 : [0, 0, 0, 0], suspension: [0, 0, 0, 0] } });
      }
      if (new URL(req.url).pathname === "/rest/sessions") return Response.json({ SESSSET_race_timescale: { currentValue: 2 }, SESSSET_private_qual: { currentValue: 0 } });
      return Response.json({});
    } });
    const poller = new LmuSupplementalRest({ baseUrl: `http://127.0.0.1:${server.port}` });
    const sample = (id: string) => poller.snapshot().find((entry) => entry.semanticId === id)!;
    try {
      poller.activate({ sessionKey: "shape", vehicleId: 42 });
      await poller.refresh();
      expect(sample("lmu.rest.condition.aero").observation).toMatchObject({ value: null, state: "invalid" });
      expect(sample("lmu.rest.condition.brakes").observation).toMatchObject({ value: null, state: "invalid" });
      const wire = encodeLmuContext({ schemaVersion: 1, key: { sessionKey: "shape", captureSequence: "1", frameTime: { domain: "wall-clock", milliseconds: Date.now() } }, playerVehicleId: 42, status: "active", supplemental: poller.snapshot() });
      for (const [id, value] of [["lmu.rest.condition.aero", [0, 0, 0, 0]], ["lmu.rest.condition.brakes", 0]] as const) {
        const bad = structuredClone(wire);
        const entry = bad.supplemental.find((item) => item.semanticId === id)!;
        Object.assign(entry.observation, { value, state: "ok" });
        expect(decodeLmuContext(bad)).toBeNull();
      }
      malformed = false;
      poller.stop();
      poller.activate({ sessionKey: "shape-valid-zero", vehicleId: 42 });
      await poller.refresh();
      expect(sample("lmu.rest.condition.aero").observation).toMatchObject({ value: 0, state: "ok" });
      expect(sample("lmu.rest.condition.brakes").observation).toMatchObject({ value: [0, 0, 0, 0], state: "ok" });
    } finally { poller.stop(); await server.stop(true); }
  });
});

test("exposes LMU REST weather forecast natively without inventing absent sessions", async () => {
  const forecast: LmuForecast = {
    START: { sky: 0, temperatureC: 22, rainChance: 0 },
    NODE_25: { sky: 1, temperatureC: 21.5, rainChance: 0.25 },
    NODE_50: { sky: 2, temperatureC: 20, rainChance: 0.5 },
    NODE_75: { sky: 3, temperatureC: 19, rainChance: 0.75 },
    FINISH: { sky: 4, temperatureC: 18, rainChance: 1 },
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/rest/sessions/weather") {
        const nodes = Object.fromEntries(LMU_FORECAST_NODES.map((node) => [node, {
          WNV_RAIN_CHANCE: { currentValue: forecast[node].rainChance * 100 },
          WNV_SKY: { currentValue: forecast[node].sky },
          WNV_TEMPERATURE: { currentValue: forecast[node].temperatureC },
        }]));
        return Response.json({ RACE: nodes });
      }
      return Response.json({});
    },
  });
  const bare = normalizeLMUSourceFrame(decodeLMUSourceFrame(encodeLMUSourceFrame(playerMemory(), 1000)!)!);
  expect(bare?.lmu?.weatherForecast).toBeUndefined();
  const poller = new LmuSupplementalRest({ baseUrl: `http://127.0.0.1:${server.port}` });
  try {
    poller.activate({ sessionKey: "forecast", vehicleId: 42 });
    await poller.refresh();
    const context: LmuLiveContext = {
      schemaVersion: 1,
      key: {
        sessionKey: "forecast",
        captureSequence: "1",
        frameTime: { domain: "wall-clock", milliseconds: 1000 },
      },
      playerVehicleId: 42,
      status: "active",
      supplemental: poller.snapshot(),
    };
    const frame = decodeLMUSourceFrame(encodeLMUSourceFrame(playerMemory(), 1000, { context })!)!;
    const packet = normalizeLMUSourceFrame(frame);
    expect(packet?.lmu?.weatherForecast).toEqual({ race: forecast });
    expect(packet?.lmu?.weatherForecast?.practice).toBeUndefined();
    expect(packet?.lmuContext?.supplemental.find((entry) => entry.semanticId === "lmu.rest.forecast.race")?.observation)
      .toMatchObject({ value: forecast, state: "ok" });
  } finally {
    poller.stop();
    await server.stop(true);
  }
});

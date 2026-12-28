import { expect, test } from "bun:test";
import { createSocket, type Socket } from "node:dgram";
import { readFile } from "node:fs/promises";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { resetParserState } from "@raceiq/backend-core/games/packet-dispatch";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { UdpListener } from "../../../src/runtime/udp-listener";
import { readGT7TransportConfig } from "../../../src/runtime/gt7-transport";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { NO_UDP_COUNTERS, type UdpSource, type UdpCounters } from "../../../src/runtime/udp-receiver";

test("GT7 receive port defaults, persisted setting, and environment override", () => {
  expect(readGT7TransportConfig({}).port).toBe(33740);
  expect(readGT7TransportConfig({}, 33741).port).toBe(33741);
  expect(readGT7TransportConfig({ GT7_UDP_PORT: "33800" }, 33741).port).toBe(33800);
  expect(() => readGT7TransportConfig({}, 1023)).toThrow();
  expect(() => readGT7TransportConfig({ GT7_UDP_PORT: "1.5" })).toThrow();
});

function bind(socket: Socket, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(port, "127.0.0.1", () => {
      socket.off("error", reject);
      resolve(socket.address().port);
    });
  });
}

function close(socket: Socket): Promise<void> {
  return new Promise(resolve => socket.close(resolve));
}

async function unusedPort(): Promise<number> {
  const socket = createSocket("udp4");
  const port = await bind(socket, 0);
  await close(socket);
  return port;
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("GT7 transport timed out")), 3000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("flag off leaves the GT7 port unbound and skips direct heartbeat", async () => {
  const flags = featureFlags();
  const saved = process.env;
  const listener = new UdpListener();
  const probe = createSocket("udp4");
  const consoleSocket = createSocket("udp4");
  const heartbeats: Buffer[] = [];
  consoleSocket.on("message", frame => heartbeats.push(frame));
  try {
    await bind(consoleSocket, 33739);
    const gt7Port = await bind(probe, 0);
    process.env = { ...saved, GT7_UDP_PORT: String(gt7Port), GT7_TELEMETRY_MODE: "direct", GT7_PS_IP: "127.0.0.1" };
    setFeatureFlags({ ...flags, gt7: false });
    // Starting the shared listener succeeds even while the GT7 port is occupied.
    await listener.start(0, "127.0.0.1");
    expect(listener.port).not.toBe(gt7Port);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(heartbeats).toHaveLength(0);
  } finally {
    await listener.stop();
    await close(probe);
    await close(consoleSocket);
    process.env = saved;
    setFeatureFlags(flags);
  }
});

for (const mode of ["relay", "direct"] as const) {
  test(`GT7 ${mode} receives the original datagram and handles heartbeats`, async () => {
    initGameAdapters(true);
    initServerGameAdapters(true);
    resetParserState("gt7");
    const flags = featureFlags();
    const saved = { ...process.env };
    const previousSettings = loadSettings();
    const consoleSocket = createSocket("udp4");
    const sender = createSocket("udp4");
    const received = Promise.withResolvers<{ gameId: string; source: unknown }>();
    const listener = new UdpListener(async (packet, source) => {
      received.resolve({ gameId: packet.gameId, source });
    });
    const heartbeats: Buffer[] = [];
    const heartbeatReceived = Promise.withResolvers<void>();
    consoleSocket.on("message", frame => { heartbeats.push(frame); heartbeatReceived.resolve(); });
    try {
      await bind(consoleSocket, 33739);
      const gt7Port = await unusedPort();
      // Relay validates the saved setting; direct validates the environment override.
      if (mode === "relay") {
        delete process.env.GT7_UDP_PORT;
        saveSettings({ ...previousSettings, gt7UdpPort: gt7Port });
      } else {
        process.env.GT7_UDP_PORT = String(gt7Port);
      }
      process.env.GT7_TELEMETRY_MODE = mode;
      process.env.GT7_PS_IP = "127.0.0.1";
      delete process.env.GT7_PACKET_FORMAT;
      setFeatureFlags({ ...flags, gt7: true });
      await listener.start(0, "127.0.0.1");
      const fixture = await readFile(new URL("../../../../../packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url));
      sender.send(fixture, gt7Port, "127.0.0.1");
      const result = await withTimeout(received.promise);
      expect(result.gameId).toBe("gt7");
      expect(result.source).toEqual(fixture);
      if (mode === "direct") {
        await withTimeout(heartbeatReceived.promise);
        expect(heartbeats[0]?.toString("ascii")).toBe("C");
      } else {
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(heartbeats).toHaveLength(0);
      }
    } finally {
      await listener.stop();
      setFeatureFlags(flags);
      saveSettings(previousSettings);
      sender.close();
      await close(consoleSocket);
      for (const key of ["GT7_UDP_PORT", "GT7_TELEMETRY_MODE", "GT7_PS_IP", "GT7_PACKET_FORMAT"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  }, 10000);
}


test("GT7 replay traffic disconnects the driving seat even while UDP remains busy", async () => {
  initGameAdapters(true);
  initServerGameAdapters(true);
  const changes: (string | null)[] = [];
  let counters: UdpCounters = { ...NO_UDP_COUNTERS, readAtMs: 1000 };
  const source: UdpSource = {
    get counters() { return counters; },
    start: async () => 5301,
    stop: async () => {},
    gameChanged: gameId => { changes.push(gameId); },
  };
  const listener = new UdpListener();
  listener.useSource(source);
  try {
    await listener.start(0, "127.0.0.1");
    counters = { ...counters, gameId: "gt7", readAtMs: 2000, totalPackets: 60, acceptedPackets: 60 };
    await Bun.sleep(1100);
    expect(listener.receiving).toBe(true);
    expect(changes).toEqual(["gt7"]);
    // One second of paused, accepted frames does not disconnect.
    counters = { ...counters, readAtMs: 3000, totalPackets: 120, acceptedPackets: 120 };
    await Bun.sleep(1100);
    expect(listener.receiving).toBe(true);
    expect(changes).toEqual(["gt7"]);
    // Replay still sends raw datagrams, but none are accepted for driving.
    counters = { ...counters, readAtMs: 4000, totalPackets: 180 };
    await Bun.sleep(1100);
    expect(listener.packetsPerSec).toBe(60);
    expect(listener.receiving).toBe(false);
    expect(changes).toEqual(["gt7", null]);
  } finally {
    await listener.stop();
  }
}, 10000);

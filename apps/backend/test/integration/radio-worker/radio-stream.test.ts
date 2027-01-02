import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { RADIO_AUDIO_CLIENT_TARGET_MS, RADIO_AUDIO_DIRECT_PATH, RADIO_AUDIO_PACKET_BYTES } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { RadioProducer } from "../../../src/radio-worker/producer";
import { radioWorker } from "../../../src/runtime/radio";
import { blockThisThreadUntil } from "../../support/runtime/live-worker-harness";
import { audioUrl } from "../../support/radio-worker/audio-client";
import { spotterLine, startRadioHarness, type RadioHarness } from "../../support/radio-worker/radio-harness";
import { toneWav } from "../../support/radio-worker/tone";

const MAX_RADIO_LATENCY_MS = 100;
let radio: RadioHarness;

beforeAll(async () => { radio = await startRadioHarness(); });
afterAll(async () => { await radio.stop(); });

const bytesOf = (packets: Uint8Array[]): Buffer => Buffer.concat(packets);

async function quiet(packets: Uint8Array[]): Promise<void> {
  let seen = -1;
  while (seen !== packets.length) {
    seen = packets.length;
    await Bun.sleep(100);
  }
}

test("the main socket relays the same packets as the direct socket", async () => {
  const direct = await radio.connectDirect("browser");
  direct.setReady(true);
  await radio.waitForListening(true);
  radioWorker.producer.beep(1, 0.5);
  await direct.until(() => direct.packets.length > 0);
  await quiet(direct.packets);
  await direct.close();
  await radio.waitForListening(false);

  const relayed = await radio.connectMain("browser");
  relayed.setReady(true);
  await radio.waitForListening(true);
  radioWorker.producer.beep(1, 0.5);
  await relayed.until(() => relayed.packets.length > 0);
  await quiet(relayed.packets);
  expect(relayed.packets.every((packet) => packet.byteLength === RADIO_AUDIO_PACKET_BYTES)).toBe(true);
  expect(bytesOf(relayed.packets)).toEqual(bytesOf(direct.packets));
  await relayed.close();
  await radio.waitForListening(false);
});

test("one client gets the audio: a ready desktop first, else the longest-connected ready browser", async () => {
  const first = await radio.connectMain("browser");
  const second = await radio.connectDirect("browser");
  const desktop = await radio.connectDirect("desktop");
  const clients = { first, second, desktop };
  const recipientsOfBeep = async (): Promise<string[]> => {
    const before = Object.values(clients).map(({ packets }) => packets.length);
    radioWorker.producer.beep(0, 0.5);
    await radio.waitFor(() => Object.values(clients).some(({ packets }, index) => packets.length > before[index]), "beep packets");
    await Bun.sleep(150);
    return Object.entries(clients).filter(([, { packets }], index) => packets.length > before[index]).map(([name]) => name);
  };

  first.send("not json");
  first.send(JSON.stringify({ type: "future-message", ready: true }));
  second.setReady(true);
  await radio.waitForListening(true);
  expect(await recipientsOfBeep()).toEqual(["second"]);

  first.setReady(true);
  desktop.setReady(true);
  await Bun.sleep(100);
  expect(await recipientsOfBeep()).toEqual(["desktop"]);

  desktop.setReady(false);
  await Bun.sleep(100);
  expect(await recipientsOfBeep()).toEqual(["first"]);

  const text = "Car left, hold your line.";
  radio.speech.set(text, toneWav(800));
  const line = spotterLine(text);
  radioWorker.producer.line(line);
  await first.until(() => first.packets.length > 0);
  await radio.waitForStatus(line.deliveryId, "started");
  const secondBefore = second.packets.length;
  await first.close();
  await radio.waitForStatus(line.deliveryId, "completed");
  expect(second.packets.length - secondBefore).toBeGreaterThan(10);
  await radio.waitFor(() => radio.speaking.at(-1) === false, "the radio to stop speaking");
  expect(radio.speaking.at(-2)).toBe(true);

  await second.close();
  await desktop.close();
  await radio.waitForListening(false);
  const warnings = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const unheard of [spotterLine(text), spotterLine(text)]) {
      radioWorker.producer.line(unheard);
      await radio.waitForStatus(unheard.deliveryId, "failed");
      expect(radio.statuses.find(({ deliveryId }) => deliveryId === unheard.deliveryId)?.reason).toBe("audio-blocked");
    }
    await radio.waitFor(() => warnings.mock.calls.length > 0, "the refusal to be logged");
    expect(warnings.mock.calls.flat().filter((message) => String(message).includes("audio-blocked"))).toHaveLength(1);
  } finally {
    warnings.mockRestore();
  }
});

test("a cached line plays to its end while the main thread is blocked", async () => {
  const text = "Car right.";
  const PACKETS_IN_LINE = 60;
  radio.prewarm(text, toneWav(1_200));
  const arrived = new Int32Array(new SharedArrayBuffer(4));
  const client = new Worker(new URL("../../support/radio-worker/arrival-client.ts", import.meta.url), {
    workerData: { url: audioUrl(await radio.directPort(), RADIO_AUDIO_DIRECT_PATH, "browser"), arrived },
  });
  try {
    await radio.waitForListening(true);
    const line = spotterLine(text);
    radioWorker.producer.line(line);
    await radio.waitForStatus(line.deliveryId, "started");
    // Packet timing is covered with a fake clock in packages/live-engineer/test/unit/server/radio/station.test.ts.
    expect(blockThisThreadUntil(arrived, PACKETS_IN_LINE, 10_000)).toBeGreaterThanOrEqual(PACKETS_IN_LINE);
    await radio.waitForStatus(line.deliveryId, "completed");
  } finally {
    await client.terminate();
    await radio.waitForListening(false);
  }
});

test("beeps and cached lines from the live worker reach a direct client in time", async () => {
  const text = "Clear left.";
  radio.prewarm(text, toneWav(300));
  const live = new RadioProducer(() => {});
  live.connectPort(radioWorker.openLiveChannel());
  const client = await radio.connectDirect("desktop");
  client.setReady(true);
  await radio.waitForListening(true);
  const p95 = async (name: string, produce: () => void): Promise<number> => {
    const latencies: number[] = [];
    for (let run = 0; run < 100; run++) {
      const before = client.packets.length;
      const producedAt = performance.now();
      produce();
      await client.until(() => client.packets.length > before);
      latencies.push(performance.now() - producedAt);
      live.reset();
      await Bun.sleep(60);
    }
    latencies.sort((a, b) => a - b);
    console.info(`${name} to first packet: p50 ${latencies[49].toFixed(1)} ms, p95 ${latencies[94].toFixed(1)} ms, max ${latencies[99].toFixed(1)} ms`);
    return latencies[94];
  };
  try {
    expect(await p95("beep", () => live.beep(-1, 0.5))).toBeLessThanOrEqual(MAX_RADIO_LATENCY_MS - RADIO_AUDIO_CLIENT_TARGET_MS);
    expect(await p95("cached line", () => live.line(spotterLine(text)))).toBeLessThanOrEqual(MAX_RADIO_LATENCY_MS - RADIO_AUDIO_CLIENT_TARGET_MS);
  } finally {
    live.connectPort(null);
    await client.close();
    await radio.waitForListening(false);
  }
}, 60_000);

test("a lost radio worker fails its line, drops the relay and comes back", async () => {
  const text = "Three wide, you are in the middle.";
  radio.speech.set(text, toneWav(2_000));
  const client = await radio.connectMain("desktop");
  client.setReady(true);
  await radio.waitForListening(true);
  const lost = spotterLine(text);
  radioWorker.producer.line(lost);
  await radio.waitForStatus(lost.deliveryId, "started");
  let workerChanges = 0;
  const unsubscribe = radioWorker.subscribeWorkerChange(() => { workerChanges++; });

  await radio.workers.at(-1)!.terminate();
  await client.closed;
  await radio.waitForStatus(lost.deliveryId, "failed");
  expect(radio.statuses.find(({ deliveryId, status }) => deliveryId === lost.deliveryId && status === "failed")?.reason).toBe("audio-blocked");
  expect(radio.speaking.at(-1)).toBe(false);

  const returned = await radio.connectMain("desktop");
  returned.setReady(true);
  const direct = await radio.connectDirect("browser");
  expect(workerChanges).toBe(2);
  radio.speech.set("Clear right.", toneWav(100));
  await radio.waitForListening(true);
  const next = spotterLine("Clear right.");
  radioWorker.producer.line(next);
  await radio.waitForStatus(next.deliveryId, "completed");
  expect(returned.packets.length).toBeGreaterThan(0);
  expect(direct.packets).toHaveLength(0);
  unsubscribe();
}, 20_000);

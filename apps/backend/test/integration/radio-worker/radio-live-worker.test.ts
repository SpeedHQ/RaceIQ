import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { RADIO_AUDIO_PACKET_MS } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { createLiveEngineerTtsEngine } from "@raceiq/live-engineer/server";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { initServerGameAdapters } from "../../../src/games/init";
import { LiveWorkerHost } from "../../../src/live-worker/host";
import type { RadioProducerMessage, RadioStatusMessage } from "../../../src/radio-worker/protocol";
import { radioWorker } from "../../../src/runtime/radio";
import { REPLAY_CHANNEL } from "../../support/runtime/live-worker-channel";
import { bindFreeUdpPort, LOOPBACK, startUdpSender } from "../../support/runtime/live-worker-udp-replay";
import type { AudioClient } from "../../support/radio-worker/audio-client";
import { startRadioHarness, type RadioHarness } from "../../support/radio-worker/radio-harness";
import { channelLevels } from "../../support/radio-worker/tone";

const RECORDING = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";
/** Cars run close on the left, then the player passes one for second place. */
const OVERTAKE = [5_500, 8_200] as const;
const SESSION_ID_OFFSET = 7;
const FRAME_ID_OFFSET = 19;
const FRAMES_PER_SECOND = 120;
const SPEECH_MS = 4_000;
const AUDIBLE = 100;

/** The live worker's channel to the radio, with everything on it written down. */
class TappedRadio {
  readonly lines: LiveEngineerVoiceLineMessageV3[] = [];
  readonly beepPans: number[] = [];
  readonly statuses: LiveEngineerDeliveryStatusV3[] = [];
  resets = 0;
  channels = 0;
  readonly subscribeWorkerChange = (listener: () => void) => radioWorker.subscribeWorkerChange(listener);

  readonly openLiveChannel = (): MessagePort | null => {
    const radioPort = radioWorker.openLiveChannel();
    if (!radioPort) return null;
    this.channels++;
    const { port1, port2 } = new MessageChannel();
    port1.on("message", (message: RadioProducerMessage) => {
      if (message.type === "line") this.lines.push(message.line);
      else if (message.type === "beep") this.beepPans.push(message.pan);
      else this.resets++;
      radioPort.postMessage(message);
    });
    radioPort.on("message", (message: RadioStatusMessage) => {
      this.statuses.push(message.status);
      port1.postMessage(message);
    });
    return port2;
  };
}

const frames: Buffer[][] = [];
const engine = createLiveEngineerTtsEngine({
  loadSettings: () => ({ pocketTtsPath: process.execPath, liveEngineerCalloutLanguage: "en" as const }),
  resolveInstalledVoice: () => null,
  resolveOnPath: () => null,
  buildCommand: (_executable, args) => [process.execPath, join(import.meta.dir, "../../support/radio-worker/tone-pocket-tts.ts"), ...args, "--speech-ms", String(SPEECH_MS)],
  startupTimeoutMs: 10_000,
});
let radio: RadioHarness;
let client: AudioClient;
let tap: TappedRadio;
let host: LiveWorkerHost;
let udpPort: number;
let raceId = 0n;
const sender = startUdpSender();
const crash = new BroadcastChannel(REPLAY_CHANNEL);

beforeAll(async () => {
  initServerGameAdapters();
  registerDriverProfileLapNotifier(() => {});
  const [from, to] = OVERTAKE;
  const frameOf = (datagram: Buffer) => datagram.readUInt32LE(FRAME_ID_OFFSET);
  for (const datagram of readUdpDump(RECORDING, to).slice(from)) {
    const current = frames.at(-1);
    if (current && frameOf(current[0]) === frameOf(datagram)) current.push(datagram);
    else frames.push([datagram]);
  }
  radio = await startRadioHarness({ engine });
  expect((await engine.synthesize("Radio check.")).ok).toBe(true);
  client = await radio.connectDirect("desktop");
  client.setReady(true);
  await radio.waitForListening(true);
});
beforeEach(async () => {
  client.packets.length = 0;
  client.arrivals.length = 0;
  tap = new TappedRadio();
  host = new LiveWorkerHost({
    mainHttpPort: radio.mainPort,
    createWorker: (data) => new Worker(new URL("../../support/runtime/live-worker-udp-entry.ts", import.meta.url), { workerData: data }),
    radio: tap,
  });
  host.gameChanged("f1-2025");
  host.launch();
  udpPort = await bindFreeUdpPort((port) => host.start(port, LOOPBACK));
});
afterEach(() => host.shutDown());
afterAll(async () => {
  crash.close();
  await sender.close();
  await radio.stop();
  engine.stop();
});

/** The recording as a race of its own; the game gives every started or restarted race a new id. */
function newRace(): Buffer[][] {
  raceId++;
  return frames.map((frame) => frame.map((datagram) => {
    const copy = Buffer.from(datagram);
    copy.writeBigUInt64LE(raceId, SESSION_ID_OFFSET);
    return copy;
  }));
}
const statusOf = (line: LiveEngineerVoiceLineMessageV3) => tap.statuses.filter(({ deliveryId }) => deliveryId === line.deliveryId).map(({ status }) => status);
const levels = () => client.packets.map(channelLevels);
const speechMs = () => levels().filter(({ left, right }) => left > AUDIBLE && Math.abs(left - right) < left / 10).length * RADIO_AUDIO_PACKET_MS;

/** Drives through the overtake and returns the line called for it, once the radio has started it. */
async function hearOvertake(): Promise<LiveEngineerVoiceLineMessageV3> {
  const earlierLines = tap.lines.length;
  await sender.send(udpPort, newRace(), FRAMES_PER_SECOND);
  await radio.waitFor(() => tap.lines.length > earlierLines, "a line from the live worker");
  const line = tap.lines[earlierLines];
  await radio.waitFor(() => statusOf(line).includes("started"), "the line to start");
  return line;
}

test("a replayed race is heard: panned beeps for close cars and the overtake line", async () => {
  const line = await hearOvertake();
  await radio.waitFor(() => statusOf(line).includes("completed"), "the line to complete");
  expect(line).toMatchObject({ gameId: "f1-2025", mode: "automatic", family: "race-engineer" });
  expect(statusOf(line)).toEqual(["started", "completed"]);

  expect(tap.beepPans.filter((pan) => pan < -0.8).length).toBeGreaterThan(0);
  const heard = levels();
  expect(heard.filter(({ left, right }) => left > AUDIBLE && left > right * 4).length).toBeGreaterThan(0);
  expect(heard.filter(({ left, right }) => right > AUDIBLE && right > left * 4)).toHaveLength(0);
  // A beep during the line leaves its packets out of the count.
  expect(speechMs()).toBeGreaterThanOrEqual(SPEECH_MS * 0.8);
}, 60_000);

test("a restarted race stops the playing line", async () => {
  const line = await hearOvertake();
  const resets = tap.resets;
  void sender.send(udpPort, newRace().slice(0, 120));
  await radio.waitFor(() => tap.resets > resets, "the session reset");
  const resetAt = performance.now();
  await radio.waitFor(() => radio.speaking.at(-1) === false, "the radio to stop speaking");
  await Bun.sleep(300);
  const lastPacketAt = client.arrivals.at(-1)!;
  expect(lastPacketAt - resetAt).toBeLessThan(100);
  expect(speechMs()).toBeGreaterThan(0);
  expect(speechMs()).toBeLessThan(SPEECH_MS * 0.8);
  expect(statusOf(line)).toEqual(["started"]);
}, 60_000);

test("lines play again after the live worker or the radio worker is replaced", async () => {
  const first = await hearOvertake();
  await radio.waitFor(() => statusOf(first).includes("completed"), "the first line to complete");

  crash.postMessage("crash");
  await radio.waitFor(() => tap.channels === 2, "the new live worker's channel");
  const received = host.counters.totalPackets;
  await radio.waitFor(() => {
    void sender.send(udpPort, [frames[0]]);
    return host.counters.totalPackets > received;
  }, "the new live worker to receive telemetry");
  const afterLiveWorker = await hearOvertake();
  await radio.waitFor(() => statusOf(afterLiveWorker).includes("completed"), "the replacement's line to complete");

  await radio.workers.at(-1)!.terminate();
  await client.closed;
  await radio.waitFor(() => tap.channels === 3, "the new radio worker's channel");
  client = await radio.connectDirect("desktop");
  client.setReady(true);
  await radio.waitForListening(true);
  const afterRadioWorker = await hearOvertake();
  await radio.waitFor(() => statusOf(afterRadioWorker).includes("completed"), "the line on the new radio worker to complete");
  expect(client.packets.length * RADIO_AUDIO_PACKET_MS).toBeGreaterThanOrEqual(SPEECH_MS * 0.8);
}, 90_000);

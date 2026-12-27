import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { RADIO_AUDIO_CLIENT_TARGET_MS } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import type { LiveEngineerDeliveryStatusV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { radioWorker } from "../../../src/runtime/radio";
import type { AudioClient } from "../../support/radio-worker/audio-client";
import { spotterLine, startRadioHarness, voiceLine, type RadioHarness } from "../../support/radio-worker/radio-harness";
import { channelLevels, toneWav } from "../../support/radio-worker/tone";

const MAX_PREEMPTED_TAIL_MS = 120;
const AUDIBLE = 100;
let radio: RadioHarness;
let client: AudioClient;

beforeAll(async () => {
  radio = await startRadioHarness();
  client = await radio.connectDirect("desktop");
  client.setReady(true);
  await radio.waitForListening(true);
});
beforeEach(() => {
  client.packets.length = 0;
  client.arrivals.length = 0;
  radio.statuses.length = 0;
});
afterAll(async () => { await radio.stop(); });

const history = (deliveryId: string): Pick<LiveEngineerDeliveryStatusV3, "status" | "reason">[] =>
  radio.statuses.filter((entry) => entry.deliveryId === deliveryId).map(({ status, reason }) => ({ status, reason }));
const audibleArrivals = (): number[] => client.arrivals.filter((_, index) => channelLevels(client.packets[index]).left > AUDIBLE);

test("a spotter line cuts off a playing pace line", async () => {
  radio.speech.set("You are setting the race pace.", toneWav(3_000));
  radio.speech.set("Car left.", toneWav(300, 0));
  const pace = voiceLine({ family: "opponent-pace", segmentIds: ["pace.setting"], text: "You are setting the race pace." });
  radioWorker.producer.line(pace);
  await radio.waitForStatus(pace.deliveryId, "started");
  await Bun.sleep(300);
  expect(audibleArrivals().length).toBeGreaterThan(5);

  const spotter = spotterLine("Car left.");
  const calledAt = performance.now();
  radioWorker.producer.line(spotter);
  await radio.waitForStatus(spotter.deliveryId, "completed");
  const tailMs = audibleArrivals().at(-1)! - calledAt + RADIO_AUDIO_CLIENT_TARGET_MS;
  console.info(`preempted line heard for ${tailMs.toFixed(1)} ms`);
  expect(tailMs).toBeLessThanOrEqual(MAX_PREEMPTED_TAIL_MS);
  expect(history(pace.deliveryId)).toEqual([{ status: "started", reason: undefined }, { status: "preempted", reason: "superseded" }]);
  expect(history(spotter.deliveryId).map(({ status }) => status)).toEqual(["started", "completed"]);
});

test("a damage line waits for the spotter and then plays", async () => {
  radio.speech.set("Car right.", toneWav(600, 0));
  radio.speech.set("Scrape on the rear left.", toneWav(400));
  const spotter = spotterLine("Car right.");
  const damage = voiceLine({ family: "race-engineer", segmentIds: ["race-engineer.damage-rear-left-tyre"], text: "Scrape on the rear left." });
  radioWorker.producer.line(spotter);
  await radio.waitForStatus(spotter.deliveryId, "started");
  radioWorker.producer.line(damage);
  await Bun.sleep(200);
  expect(history(damage.deliveryId)).toEqual([]);

  await radio.waitForStatus(damage.deliveryId, "completed");
  expect(radio.statuses.map(({ deliveryId, status }) => [deliveryId, status])).toEqual([
    [spotter.deliveryId, "started"], [spotter.deliveryId, "completed"],
    [damage.deliveryId, "started"], [damage.deliveryId, "completed"],
  ]);
  expect(audibleArrivals().length).toBeGreaterThanOrEqual(19);
});

test("a line that expires while its speech is being made is never sent", async () => {
  const speech = Promise.withResolvers<ArrayBuffer>();
  radio.speech.set("Box this lap.", speech.promise);
  const late = voiceLine({ family: "race-engineer", segmentIds: ["race-engineer.box"], text: "Box this lap.", expiresSessionTimeMs: 200 });
  radioWorker.producer.line(late);
  await Bun.sleep(400);
  speech.resolve(toneWav(400));
  await radio.waitForStatus(late.deliveryId, "failed");
  await Bun.sleep(300);
  expect(history(late.deliveryId)).toEqual([{ status: "failed", reason: "expired" }]);
  expect(client.packets).toHaveLength(0);
});

test("an experiment line waits for the spotter and is dropped once its run ends", async () => {
  radio.speech.set("Car left.", toneWav(600, 0));
  radio.speech.set("Lap counted.", toneWav(200));
  const experimentLine = () => ({
    ...voiceLine({ family: "race-engineer", segmentIds: ["race-engineer.experiment-lap-counted"], text: "Lap counted." }),
    sessionId: "experiment-run:12", timelineEpoch: 7,
  });
  for (const ended of [false, true]) {
    const spotter = voiceLine({ family: "spotter", segmentIds: ["spotter.car-left"], text: "Car left." });
    const experiment = experimentLine();
    radioWorker.producer.line(spotter);
    radioWorker.producer.line(experiment);
    radioWorker.producer.experimentRun({ id: 12, revision: 7, ended });
    await radio.waitForStatus(spotter.deliveryId, "completed");
    await radio.waitForStatus(experiment.deliveryId, ended ? "failed" : "completed");
    expect(history(experiment.deliveryId)).toEqual(ended ? [{ status: "failed", reason: "superseded" }] : [{ status: "started", reason: undefined }, { status: "completed", reason: undefined }]);
  }
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReplaySession, SemanticLapTelemetry, SpectateLap, SpectateSample } from "@raceiq/lap-replay-contracts";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { replayPartsLap } from "../../ui/replay-parts-lap";
import { buildSpectateChannels } from "../../ui/spectate-channels";
import { readingFrameIndex } from "../../ui/spectate-frames";
import { createSpectateController, prepareSpectateLap } from "../../ui/spectate-replay";
import { loadedParts, splitReplay } from "../support/replay-parts";

initGameAdapters();

const FRAMES = 121;
const CUTS = [40, 80];
const STALE_FRAME = 50;
const REPEATED_CLOCK_FRAME = 60;
const HELD_POSE_FRAME = 70;
const OPTIONS = { gameId: "f1-2025" as const, projection: null };

/** Six seconds at 20 Hz with a stale speed, two readings of one moment and a pose that was not updated. */
function recording(): SemanticLapTelemetry {
  const envelopes = Array.from({ length: FRAMES }, (_, frame) => {
    const seconds = (frame === REPEATED_CLOCK_FRAME ? frame - 1 : frame) / 20;
    const position = frame === HELD_POSE_FRAME ? frame - 1 : frame;
    const values: Record<string, unknown> = {
      "timing.current-lap": seconds,
      "timing.distance-traveled": 500 + frame * 3,
      "motion.position-x": position * 3,
      "motion.position-y": 1,
      "motion.position-z": 10,
      "motion.yaw": 0.1,
      "motion.speed": 60 + frame / 10,
      "inputs.brake": frame % 7 === 0 ? 1 : 0,
      "inputs.drs-active": frame > 30,
      "tires.tire-wear": [frame, frame + 1, frame + 2, frame + 3].map((wear) => wear / 1000),
    };
    return {
      sequence: 1000 + frame * 2,
      observedAt: { domain: "session", milliseconds: frame * 50 },
      receivedAt: { domain: "session", milliseconds: frame * 50 },
      simulator: "f1-2025",
      values: Object.entries(values).map(([semanticId, value]) => ({
        semanticId, value, unit: null, state: "ok", freshness: frame === STALE_FRAME && semanticId === "motion.speed" ? "stale" : "fresh",
      })),
    };
  });
  return { lapId: 1, requestedSemanticIds: envelopes[0]!.values.map(({ semanticId }) => semanticId), envelopes };
}

function listed(values: SpectateSample["values"]): Record<string, unknown> {
  const plain: Record<string, unknown> = {};
  for (const id in values) plain[id] = values[id];
  return plain;
}

function described(samples: readonly SpectateSample[]) {
  const runs = [...new Set(samples.map(({ run }) => run))];
  return samples.map((sample) => ({
    time: sample.time, distance: sample.distance, run: runs.indexOf(sample.run),
    values: listed(sample.values), inputTicks: sample.inputTicks?.map(listed),
    sequence: sample.frame?.sequence, frameValues: sample.frame?.values,
  }));
}

const session = (a: SpectateLap): ReplaySession => ({ gameId: "f1-2025", a, b: null, comparison: { lapA: { id: 1 } as ReplaySession["comparison"]["lapA"], lapB: null } });

describe("a lap that loads in parts", () => {
  test("equals the whole recording once every part has arrived, in any order", () => {
    const replay = recording();
    const whole = prepareSpectateLap(replay);
    const split = splitReplay(replay, CUTS);
    replayPartsLap(loadedParts(split, [2]), OPTIONS);
    replayPartsLap(loadedParts(split, [0, 2]), OPTIONS);
    const joined = replayPartsLap(loadedParts(split, [0, 1, 2]), OPTIONS);
    expect(described(joined.samples)).toEqual(described(whole.samples));
    expect(described(joined.motionSamples!)).toEqual(described(whole.motionSamples!));
    expect(joined).toMatchObject({ duration: whole.duration, distance: whole.distance, hasProgress: whole.hasProgress });
    expect(joined.parts!.complete).toBe(true);
    expect(buildSpectateChannels(session(joined)).map(({ id }) => id)).toEqual(buildSpectateChannels(session(whole)).map(({ id }) => id));
  });

  test("shows nothing inside a missing part and keeps later samples at their own time", () => {
    const replay = recording();
    const whole = prepareSpectateLap(replay);
    const lap = replayPartsLap(loadedParts(splitReplay(replay, CUTS), [0, 2]), OPTIONS);
    const controller = createSpectateController(lap, null);
    const full = createSpectateController(whole, null);
    expect(lap.parts!.complete).toBe(false);
    expect(lap.parts!.stretches).toHaveLength(2);
    expect(lap.distance).toBeNaN();
    expect(controller.sample(3).a).toBeNull();
    const reading = controller.sample(5).a!;
    expect(reading.distance).toBeCloseTo(full.sample(5).a!.distance!, 9);
    expect(reading.values["motion.position-x"]).toBe(full.sample(5).a!.values["motion.position-x"]);
    expect(readingFrameIndex(lap, reading)).toBe(readingFrameIndex(whole, full.sample(5).a));
    expect(lap.samples.find(({ time }) => time > 3)!.run).not.toBe(lap.samples[0]!.run);
    controller.dispose();
    full.dispose();
  });

  test("keeps stale values missing and lists every reading of a moment", () => {
    const lap = replayPartsLap(loadedParts(splitReplay(recording(), CUTS), [1]), OPTIONS);
    expect(lap.samples.find(({ frameIndex }) => frameIndex === STALE_FRAME)!.values["motion.speed"]).toBeNull();
    const repeated = lap.samples.find(({ frameIndex }) => frameIndex === REPEATED_CLOCK_FRAME)!;
    expect(repeated.inputTicks!.map((values) => values["motion.position-x"])).toEqual([(REPEATED_CLOCK_FRAME - 1) * 3, REPEATED_CLOCK_FRAME * 3]);
    expect(lap.samples.find(({ frameIndex }) => frameIndex === HELD_POSE_FRAME)).toBeDefined();
    expect(lap.motionSamples!.some(({ frameIndex }) => frameIndex === HELD_POSE_FRAME)).toBe(false);
  });
});

describe("playback at the edge of what is loaded", () => {
  const original = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame, performance: Object.getOwnPropertyDescriptor(globalThis, "performance")! };
  const frames = new Map<number, FrameRequestCallback>();
  let now = 0, nextFrame = 1;
  const runUntil = (end: number) => {
    while (now < end) {
      now += 10;
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(now);
    }
  };
  beforeEach(() => {
    now = 0;
    frames.clear();
    globalThis.requestAnimationFrame = (callback) => { frames.set(nextFrame, callback); return nextFrame++; };
    globalThis.cancelAnimationFrame = (id) => { frames.delete(id); };
    Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => now } });
  });
  afterEach(() => {
    globalThis.requestAnimationFrame = original.request;
    globalThis.cancelAnimationFrame = original.cancel;
    Object.defineProperty(globalThis, "performance", original.performance);
  });

  function playToEdge() {
    const split = splitReplay(recording(), CUTS);
    const lap = replayPartsLap(loadedParts(split, [0]), OPTIONS);
    const controller = createSpectateController(lap, null, undefined, 1000);
    controller.setActive(true);
    controller.play();
    runUntil(5000);
    const edge = lap.parts!.stretches[0]!.end;
    expect(controller.getSnapshot()).toMatchObject({ time: edge, playing: true, waiting: true });
    return { controller, edge, more: () => controller.updateTelemetry(replayPartsLap(loadedParts(split, [0, 1]), OPTIONS), null) };
  }

  test("waits and goes on without a jump when the next part arrives", () => {
    const { controller, edge, more } = playToEdge();
    more();
    expect(controller.getSnapshot()).toMatchObject({ time: edge, playing: true, waiting: false });
    runUntil(now + 500);
    expect(controller.getSnapshot().time).toBeGreaterThan(edge + 0.4);
    expect(controller.getSnapshot().time).toBeLessThanOrEqual(edge + 0.5);
    controller.dispose();
  });

  test("stays paused when the user paused while it waited", () => {
    const { controller, edge, more } = playToEdge();
    controller.pause();
    more();
    runUntil(now + 500);
    expect(controller.getSnapshot()).toMatchObject({ time: edge, playing: false });
    controller.dispose();
  });

  test("lands on a requested frame when its part arrives", () => {
    const split = splitReplay(recording(), CUTS);
    const controller = createSpectateController(replayPartsLap(loadedParts(split, [0]), OPTIONS), null);
    controller.seekFrame("a", 100);
    expect(controller.getSnapshot()).toMatchObject({ a: null, waiting: true });
    controller.updateTelemetry(replayPartsLap(loadedParts(split, [0, 2]), OPTIONS), null);
    expect(controller.getSnapshot()).toMatchObject({ time: 5, waiting: false, a: { frameIndex: 100, exactFrame: true } });
    controller.dispose();
  });
});

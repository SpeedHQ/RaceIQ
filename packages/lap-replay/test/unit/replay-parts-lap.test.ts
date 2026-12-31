import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReplaySession, SemanticLapTelemetry, SpectateLap, SpectateSample } from "@raceiq/lap-replay-contracts";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import { replayPartsLap, replayPartsPair } from "../../ui/replay-parts-lap";
import { ScenePartsReceiver, ScenePartsSender } from "../../ui/spectate-scene-parts";
import { buildSpectateChannels } from "../../ui/spectate-channels";
import { readingFrameIndex } from "../../ui/spectate-frames";
import { createSpectateController, placeIRacingSpectateLaps, prepareSpectateLap } from "../../ui/spectate-replay";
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
  test("keeps an iRacing car in view on an unknown track only when shown alone", () => {
    const source = () => loadedParts(splitReplay({ ...recording(), envelopes: recording().envelopes.map((frame) => ({ ...frame, simulator: "iracing" as const, values: frame.values.filter(({ semanticId }) => !semanticId.startsWith("motion.position")) })) }, CUTS), [0, 1, 2]);
    const sources = (lap: SpectateLap) => new Set(lap.samples.map(({ scenePose }) => scenePose?.source));
    expect(sources(replayPartsLap(source(), { gameId: "iracing", projection: null }))).toEqual(new Set(["unplaced"]));
    expect(sources(replayPartsPair([source(), source()], { gameId: "iracing", projection: null })[0])).toEqual(new Set([undefined]));
  });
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

/** Covers 0.52 s to 4.9 s of `recording`, between its samples and with both sides at another pace. */
function comparisonOf(trace: "path" | "clock" | "empty"): ComparisonData {
  const times = Array.from({ length: 110 }, (_, index) => 0.52 + index * 0.04);
  const metres = times.map((time) => time * 60);
  const position = (values: number[]) => trace === "path" ? values : [];
  return {
    lapA: { id: 1 }, lapB: { id: 2 },
    traces: {
      distance: metres.map((metre) => metre * 1.01),
      elapsedTimeA: trace === "empty" ? times.map(() => Number.NaN) : times,
      elapsedTimeB: trace === "empty" ? times.map(() => Number.NaN) : times.map((time) => time + 0.01),
      positionXA: position(metres), positionZA: position(metres.map(() => 9.8)),
      positionXB: position(metres), positionZB: position(metres.map(() => 10.3)),
    },
  } as unknown as ComparisonData;
}

function withValues(change: (frame: number) => Record<string, unknown>, simulator: SemanticLapTelemetry["envelopes"][number]["simulator"] = "f1-2025"): SemanticLapTelemetry {
  const replay = recording();
  const envelopes = replay.envelopes.map((envelope, frame) => {
    const changed = change(frame);
    const known = new Set(envelope.values.map(({ semanticId }) => semanticId));
    const added = Object.entries(changed).filter(([id]) => !known.has(id)).map(([semanticId, value]) => ({ semanticId, value, unit: null, state: "ok" as const, freshness: "fresh" as const }));
    return { ...envelope, simulator, values: [...envelope.values.map((entry) => entry.semanticId in changed ? { ...entry, value: changed[entry.semanticId] } : entry), ...added] };
  });
  return { ...replay, envelopes };
}

describe("a lap of a comparison that loads in parts", () => {
  for (const trace of ["path", "clock", "empty"] as const) for (const side of ["a", "b"] as const) {
    test(`equals the whole recording on side ${side} of a comparison with ${trace} traces`, () => {
      const replay = withValues((frame) => ({ "timing.distance-traveled": 500 + Math.floor(frame / 8) * 24 }));
      const comparison = comparisonOf(trace);
      const whole = prepareSpectateLap(replay, comparison, side);
      const lap = replayPartsLap(loadedParts(splitReplay(replay, [REPEATED_CLOCK_FRAME + 5]), [0, 1]), { ...OPTIONS, comparison, side });
      expect(described(lap.samples)).toEqual(described(whole.samples));
      expect(described(lap.motionSamples!)).toEqual(described(whole.motionSamples!));
      expect(lap).toMatchObject({ duration: whole.duration, distance: whole.distance, hasProgress: whole.hasProgress, maximumGapSeconds: whole.maximumGapSeconds });
      const distances = lap.samples.map(({ distance }) => distance);
      if (trace !== "empty") {
        expect(distances[0]).toBeNaN();
        expect(distances.at(-1)).toBeNaN();
        expect(distances[50]).toBeCloseTo(50 * 3 * 1.01, trace === "path" ? 6 : -1);
      }
    });
  }

  test("places both iRacing laps where the whole recordings place them", () => {
    const located = (offset: number) => withValues((frame) => ({ "motion.latitude": 53 + offset + frame * 1e-5, "motion.longitude": -2 + frame * 2e-5 }), "iracing");
    const replays = [located(0), located(0.0002)] as const;
    const comparison = comparisonOf("clock");
    const whole = placeIRacingSpectateLaps([prepareSpectateLap(replays[0], comparison, "a"), prepareSpectateLap(replays[1], comparison, "b")], null);
    const sourceOf = (replay: SemanticLapTelemetry) => loadedParts(splitReplay(replay, CUTS), [0, 1, 2]);
    const laps = replayPartsPair([sourceOf(replays[0]), sourceOf(replays[1])], { gameId: "iracing", projection: null, comparison });
    for (const side of [0, 1] as const) {
      expect(laps[side].samples.map(({ scenePose }) => scenePose)).toEqual(whole[side].samples.map(({ scenePose }) => scenePose));
      expect(laps[side].samples[30]!.scenePose).toMatchObject({ source: "measured" });
    }
  });

  test("reaches the renderer with both laps on the distances of the comparison", () => {
    const comparison = comparisonOf("path");
    const source = () => loadedParts(splitReplay(recording(), CUTS), [0, 1, 2]);
    const [a, b] = replayPartsPair([source(), source()], { ...OPTIONS, comparison });
    const received = new ScenePartsReceiver().receive(structuredClone(new ScenePartsSender().prepare({ gameId: "f1-2025", comparison, a, b }, null)));
    expect(described(received.a.samples)).toEqual(described(a.samples));
    expect(described(received.b!.samples)).toEqual(described(b.samples));
  });

  test("plays on to the end of the longer lap B after the parts replace the first load", () => {
    const long = recording(), short = { ...long, envelopes: long.envelopes.slice(0, 101) };
    const comparison = comparisonOf("path");
    const sources = [loadedParts(splitReplay(short, CUTS), [0, 1, 2]), loadedParts(splitReplay(long, CUTS), [0, 1, 2])] as const;
    const controller = createSpectateController(prepareSpectateLap(short, comparison, "a"), prepareSpectateLap(long, comparison, "b"));
    controller.updateTelemetry(...replayPartsPair(sources, { ...OPTIONS, comparison }));
    controller.setPositionLock(false);
    controller.scrub(5.5);
    expect(controller.getSnapshot()).toMatchObject({ time: 5.5, duration: 6, waiting: false });
    expect(controller.getPlaybackUpdate().playableUntil).toBe(6);
    controller.dispose();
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

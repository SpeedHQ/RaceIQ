import { resolveBalance, resolveWheelStates } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { describe, expect, test } from "bun:test";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { createSpectateController, placeIRacingSpectateLaps, prepareSpectateLap, sampleLap, vehicleSideslipDegrees } from "@raceiq/lap-replay/ui";
import type { RecordedSpectateLap, SpectateLap, SpectateSample } from "@raceiq/lap-replay-contracts";
import { channelValue } from "@raceiq/lap-replay/ui";
import type { SpectateChannel } from "../../ui/spectate-channels";
import { placeSoloIRacingLap, estimateWheelSlipAngles, resolveWheelSlipGeometry, sampleMotion, spectateSamplePosition, AMS2_POLO_APPROXIMATE_GEOMETRY, AMS2_POLO_GEOMETRY_DISCLOSURE } from "../../ui/spectate-replay";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { buildSpectateChannels } from "../../ui/spectate-channels"
import type { SpectatePair } from "@raceiq/lap-replay-contracts"
import type { OpponentSemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { alignLmuOpponentPositionTraces } from "../../server/opponent-routes";
import { fixedIRacingBoundaries, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { createRendererPlayback } from "../../ui/spectate-scene-worker";

initGameAdapters();
test("AMS2 dashboard metric descriptors retain canonical balance and traction outputs", () => {
  const balanceMetric = {
    source: "derived" as const,
    confidence: "high" as const,
    binding: { kind: "derived" as const, derivation: "physical-balance-v1" as const, requires: ["motion.speed", "motion.acceleration-x", "motion.angular-velocity-y"] },
  };
  const tractionMetric = {
    source: "derived" as const,
    confidence: "exact" as const,
    display: "per-wheel" as const,
    binding: { kind: "derived" as const, derivation: "traction-v1" as const, requires: ["motion.speed", "inputs.steer", "tires.wheel-rotation-speed"] },
  };
  const reading = { values: {
    "motion.speed": 20,
    "motion.acceleration-x": -9.81,
    "motion.angular-velocity-y": 0,
    "inputs.steer": 0.2,
    "tires.wheel-rotation-speed": [60, 60, 60, 60],
  } };
  expect(resolveBalance(reading, balanceMetric)?.state).toBe("understeer");
  expect(resolveBalance({ values: { ...reading.values, "motion.speed": 0 } }, balanceMetric)?.state).toBe("neutral");
  expect(resolveBalance({ values: { ...reading.values, "motion.angular-velocity-y": null } }, balanceMetric)).toBeNull();
  expect(resolveWheelStates(reading, tractionMetric).every(state => state !== null)).toBe(true);
  expect(resolveWheelStates({ values: { ...reading.values, "tires.wheel-rotation-speed": null } }, tractionMetric)).toEqual([null, null, null, null]);
});

test("opponent distance alignment preserves exact samples around missing distances", () => {
  const rows = [0, 10, null, 30, 40].map((distance, index) => {
    const channel = (semanticId: string, value: number | null) => ({
      semanticId, value, state: value === null ? "missing" : "ok", freshness: "fresh",
      provenance: { sourceObservation: { updateSequence: BigInt(index) } },
      mappingStatus: "mapped", confidence: null, confidenceComponents: {}, limitations: [],
    });
    return {
      captureSequence: String(index),
      competitor: {
        vehicleId: "car", incarnation: "1",
        channels: {
          "race.competitor.lap-distance": channel("race.competitor.lap-distance", distance),
          "motion.competitor.position.x": channel("motion.competitor.position.x", index * 10),
          "motion.competitor.position.z": channel("motion.competitor.position.z", index * 100),
        },
      },
    };
  });
  const opponent = {
    vehicleId: "car", incarnation: "1", endSequence: "-1",
    frames: rows.map(({ captureSequence, competitor }) => ({ captureSequence, competitors: [competitor] })),
  };
  const result = alignLmuOpponentPositionTraces(rows as never, opponent as never, { step: 10 });
  const x = result!.traces.find((trace) => trace.semanticId === "motion.position-x")!;
  expect(x.player[1]!.value).toBe(10);
  expect(x.player[2]!.value).toBeNull();
  expect(x.player[3]!.value).toBe(30);
});

function lap(duration: number, distanceAt: (time: number) => number): RecordedSpectateLap {
  const samples: SpectateSample[] = Array.from({ length: Math.round(duration * 20) + 1 }, (_, index) => {
    const time = index / 20;
    return {
      time,
      distance: distanceAt(time),
      run: 0,
      values: {
        "motion.position-x": distanceAt(time),
        "motion.position-z": 10,
        "motion.yaw": time < 0.05 ? 3.1 : -3.1,
        "inputs.gear": time < 0.05 ? 2 : 3,
        "fuel.ers-deploy-mode": time < 0.05 ? 1 : 3,
        "tires.test": [time, time + 1, time + 2, time + 3],
      },
    };
  });
  return { samples, duration, distance: distanceAt(duration), hasProgress: true, replay: { lapId: 1, envelopes: [], requestedSemanticIds: [] } };
}

function recordedLap(duration: number, distanceAt: (time: number) => number): RecordedSpectateLap {
  const result = lap(duration, distanceAt);
  result.replay.envelopes = result.samples.map((sample, index) => {
    const frame = {
      sequence: 1000 + index * 10,
      simulator: "fm-2023" as const,
      observedAt: { domain: "session", milliseconds: sample.time * 1000 },
      receivedAt: { domain: "session", milliseconds: sample.time * 1000 },
      values: Object.entries(sample.values).map(([semanticId, value]) => ({ semanticId, value })),
    };
    sample.frame = frame;
    return frame;
  });
  return result;
}
test("AMS2 vehicle sideslip uses ground-plane motion relative to heading and rejects unavailable spans", () => {
  const source = lap(0.1, time => time);
  source.samples = [0, 0.05, 0.1].map((time, index) => ({
    time, distance: time * 10, run: index === 2 ? 1 : 0,
    values: { "motion.position-x": time * 10, "motion.position-z": 0, "motion.yaw": Math.PI / 2 },
  }));
  source.maximumGapSeconds = 0.1;
  source.replay.envelopes = [{ simulator: "ams2" } as never];
  expect(vehicleSideslipDegrees(source, 0.025)).toBeCloseTo(0);
  source.samples[1]!.values = { ...source.samples[1]!.values, "motion.position-z": -0.5 };
  expect(vehicleSideslipDegrees(source, 0.025)).toBeCloseTo(45);
  source.samples[1]!.values = { ...source.samples[1]!.values, "motion.position-z": 0, "motion.position-x": -0.5 };
  expect(Math.abs(vehicleSideslipDegrees(source, 0.025)!)).toBeCloseTo(180);
  source.samples[1]!.values = { ...source.samples[1]!.values, "motion.position-x": 0.01 };
  expect(vehicleSideslipDegrees(source, 0.025)).toBeNull();
  source.samples[1]!.values = { ...source.samples[1]!.values, "motion.position-x": 0.5 };
  source.samples[1]!.values = { ...source.samples[1]!.values, "motion.yaw": null };
  expect(vehicleSideslipDegrees(source, 0.025)).toBeNull();
  expect(vehicleSideslipDegrees(source, 0.075)).toBeNull();
  expect(vehicleSideslipDegrees(source, 0.2)).toBeNull();
});
test("AMS2 Polo geometry approximation is limited to its identity and yields to exact dimensions", () => {
  expect(resolveWheelSlipGeometry("ams2", "325487790", undefined)).toEqual({ model: AMS2_POLO_APPROXIMATE_GEOMETRY, estimated: true });
  expect(AMS2_POLO_APPROXIMATE_GEOMETRY).toEqual({ halfWheelbase: 1.276, halfFrontTrack: 0.75, halfRearTrack: 0.7415 });
  expect(AMS2_POLO_GEOMETRY_DISCLOSURE).toContain("road-going Volkswagen Polo proxy");
  expect(AMS2_POLO_GEOMETRY_DISCLOSURE).toContain("Not verified for AMS2 TSI Cup or game physics");
  const exact = { halfWheelbase: 1.2, halfFrontTrack: 0.7, halfRearTrack: 0.69 };
  expect(resolveWheelSlipGeometry("ams2", "325487790", exact)).toEqual({ model: exact, estimated: false });
  expect(resolveWheelSlipGeometry("ams2", "other", undefined)).toBeUndefined();
  expect(resolveWheelSlipGeometry("fm-2023", "325487790", undefined)).toBeUndefined();
});
test("AMS2 replay estimates per-wheel slip angle from adjacent native wheel paths", () => {
  const geometry = { halfWheelbase: 1.3, halfFrontTrack: 0.8, halfRearTrack: 0.75 };
  const makeLap = (samples: SpectateSample[]) => ({
    ...lap(0.1, time => time * 10),
    samples,
    maximumGapSeconds: 0.1,
    replay: { lapId: 1, requestedSemanticIds: [], envelopes: [{ simulator: "ams2" } as never] },
  });
  const straight = [0, 0.05, 0.1].map((time, index): SpectateSample => ({
    time, distance: time * 10, run: 0,
    values: { "motion.position-x": 0, "motion.position-z": time * 10, "motion.yaw": 0, "motion.speed": 10, "inputs.steer": 0 },
  }));
  expect(estimateWheelSlipAngles(makeLap(straight), 0.05, geometry)).toEqual([0, 0, 0, 0]);
  expect(estimateWheelSlipAngles(makeLap(straight), 0.025, geometry)).toEqual([0, 0, 0, 0]);

  const yawRate = 0.2;
  const turning = [0, 0.05, 0.1].map((time): SpectateSample => ({
    time, distance: time * 10, run: 0,
    values: {
      "motion.position-x": (10 / yawRate) * (1 - Math.cos(yawRate * time)),
      "motion.position-z": (10 / yawRate) * Math.sin(yawRate * time),
      "motion.yaw": yawRate * time, "motion.speed": 10, "inputs.steer": 0,
    },
  }));
  const turningAngles = estimateWheelSlipAngles(makeLap(turning), 0.05, geometry);
  expect(turningAngles[0]).toBeCloseTo(turningAngles[1]!);
  expect(turningAngles[2]).toBeCloseTo(turningAngles[3]!);
  expect(turningAngles[0]).not.toBeCloseTo(turningAngles[2]!);

  const steered = straight.map(sample => ({ ...sample, values: { ...sample.values, "inputs.steer": 40 } }));
  const steeringAdjusted = estimateWheelSlipAngles(makeLap(steered), 0.05, geometry);
  expect(steeringAdjusted[0]).toBeGreaterThan(0);
  expect(steeringAdjusted[1]).toBeGreaterThan(0);
  expect(steeringAdjusted[2]).toBeCloseTo(0);
  expect(steeringAdjusted[3]).toBeCloseTo(0);

  const missing = straight.map(sample => ({ ...sample, values: { ...sample.values, "motion.position-x": null } }));
  expect(estimateWheelSlipAngles(makeLap(missing), 0.05, geometry)).toEqual([null, null, null, null]);
  const missingSteering = straight.map(sample => ({ ...sample, values: { ...sample.values, "inputs.steer": null } }));
  expect(estimateWheelSlipAngles(makeLap(missingSteering), 0.05, geometry)).toEqual([null, null, null, null]);
  const gap = straight.map((sample, index) => ({ ...sample, time: index === 2 ? 0.5 : sample.time }));
  expect(estimateWheelSlipAngles(makeLap(gap), 0.5, geometry)).toEqual([null, null, null, null]);
  const boundary = straight.map((sample, index) => ({ ...sample, run: index === 2 ? 1 : 0 }));
  expect(estimateWheelSlipAngles(makeLap(boundary), 0.1, geometry)).toEqual([null, null, null, null]);
  const slow = straight.map(sample => ({ ...sample, values: { ...sample.values, "motion.speed": 0.5 } }));
  expect(estimateWheelSlipAngles(makeLap(slow), 0.05, geometry)).toEqual([null, null, null, null]);
  expect(estimateWheelSlipAngles(makeLap(straight), Number.NaN, geometry)).toEqual([null, null, null, null]);
  expect(estimateWheelSlipAngles(makeLap(straight), 0.05, { ...geometry, halfWheelbase: 0 })).toEqual([null, null, null, null]);
});
test("replay holds native aid activation until its next sample and rejects stale activity", () => {
  const replay = recordedLap(0.15, time => time * 20).replay;
  replay.envelopes.forEach((frame, index) => {
    frame.values.push(
      { semanticId: "electronics.tc-active", value: index === 0 },
      { semanticId: "electronics.abs-active", value: index === 1, freshness: index === 2 ? "stale" : "fresh" },
    );
  });
  const controller = createSpectateController(prepareSpectateLap(replay), null);
  try {
    expect(controller.sample(0.025).a?.values["electronics.tc-active"]).toBe(true);
    expect(controller.sample(0.025).a?.values["electronics.abs-active"]).toBe(false);
    expect(controller.sample(0.05).a?.values["electronics.tc-active"]).toBe(false);
    expect(controller.sample(0.075).a?.values["electronics.abs-active"]).toBe(true);
    expect(controller.sample(0.1).a?.values["electronics.abs-active"]).toBeNull();
    expect(controller.sample(0.125).a?.values["electronics.abs-active"]).toBeNull();
    expect(controller.sample(0.2).a?.values["electronics.tc-active"]).toBeUndefined();
  } finally { controller.dispose(); }
});
test("single replay uses native progress and frame seeks without a comparison lap", () => {
  const replay = recordedLap(1, (time) => time * 20).replay;
  replay.envelopes.forEach((frame, index) => {
    frame.values.push(
      { semanticId: "timing.current-lap", value: 12 + index / 20 },
      { semanticId: "timing.distance-traveled", value: 500 + index },
      { semanticId: "inputs.throttle", value: index === 0 ? 0 : 0.5 },
    );
  });
  const prepared = prepareSpectateLap(replay);
  expect(prepared.hasProgress).toBe(true);
  expect(prepared.samples[0]!.distance).toBe(0);
  expect(prepared.samples[0]!.values["inputs.throttle"]).toBe(0);
  const controller = createSpectateController(prepared, null);
  try {
    expect(controller.getSnapshot().canLock).toBe(false);
    controller.setPositionLock(true);
    expect(controller.getSnapshot().positionLock).toBe(false);
    controller.seekFrame("a", 10);
    expect(controller.getSnapshot().time).toBeCloseTo(0.5);
    expect(controller.getSnapshot().a?.distance).toBe(10);
    expect(controller.getSnapshot().b).toBeNull();
    controller.seekFrame("b", 10);
    expect(controller.getSnapshot().time).toBeCloseTo(0.5);
    expect(controller.sample(0.5).b).toBeNull();
  } finally { controller.dispose(); }
});
test("single replay spreads a slow-refresh lap distance along the driven path", () => {
  const x = (index: number) => 0.05 * index * index;
  const prepared = prepareSpectateLap({
    lapId: 1,
    requestedSemanticIds: ["motion.position-x", "motion.position-z", "timing.distance-traveled"],
    envelopes: Array.from({ length: 21 }, (_, index) => ({
      sequence: index,
      simulator: "lmu" as const,
      observedAt: { domain: "session", milliseconds: index * 10 },
      receivedAt: { domain: "session", milliseconds: index * 10 },
      values: [
        { semanticId: "motion.position-x", value: x(index) },
        { semanticId: "motion.position-z", value: 0 },
        { semanticId: "timing.distance-traveled", value: 100 + x(index - (index % 5)) },
      ],
    })),
  });
  expect(prepared.hasProgress).toBe(true);
  prepared.samples.forEach((sample, index) => expect(sample.distance).toBeCloseTo(x(index), 6));
});

test("opponent replay keeps native partial-lap distance and never aligns uncovered progress", () => {
  const player = recordedLap(1, (time) => 500 + time * 20).replay;
  const opponentFrames = recordedLap(1, (time) => 510 + time * 20).replay.envelopes;
  for (const [frames, start] of [[player.envelopes, 500], [opponentFrames, 510]] as const) {
    frames.forEach((frame, index) => {
      frame.simulator = "lmu";
      frame.values = frame.values.filter((value) => value.semanticId.startsWith("motion."));
      frame.values.push(
        { semanticId: "timing.current-lap", value: 42 + index / 20 },
        { semanticId: "timing.distance-traveled", value: start + index },
      );
    });
  }
  const opponent: OpponentSemanticLapTelemetry = {
    opponentLapId: "opaque-native-lap",
    sourceRevision: "capture-revision",
    requestedSemanticIds: ["motion.position-x", "motion.position-z", "motion.yaw", "timing.current-lap", "timing.distance-traveled"],
    envelopes: opponentFrames,
  };
  const a = prepareSpectateLap(player, undefined, "a", { preserveLapDistance: true });
  const b = prepareSpectateLap(opponent, undefined, "b", { preserveLapDistance: true });
  const controller = createSpectateController(a, b);
  try {
    expect(controller.getSnapshot().positionLock).toBe(true);
    expect(controller.sample(0).b).toBeNull();
    expect(controller.sample(0.75).a?.distance).toBe(515);
    expect(controller.sample(0.75).b?.distance).toBe(515);
    expect(controller.sample(0.75).b?.pose?.x).toBe(515);
    expect(controller.sample(0.75).b?.values["inputs.gear"]).toBeUndefined();
  } finally { controller.dispose(); }
});
test("replay and compare sample recorded pitch and roll independently without bridging missing frames", () => {
  const makeLap = (pitch: number, roll: number) => {
    const replay = recordedLap(0.1, time => time * 20).replay;
    replay.envelopes.forEach((frame, index) => {
      frame.simulator = "ac-evo";
      frame.values.push(
        { semanticId: "motion.pitch", value: pitch * index },
        { semanticId: "motion.roll", value: index === 0 ? roll : -roll, ...(index === 2 ? { freshness: "stale" } : {}) },
      );
    });
    return prepareSpectateLap(replay);
  };
  const a = makeLap(0.1, 3.1), b = makeLap(-0.2, 0.1);
  const controller = createSpectateController(a, b);
  try {
    controller.setPositionLock(false);
    const reading = controller.sample(0.025);
    expect(reading.a?.pose?.pitch).toBeCloseTo(0.05);
    expect(reading.a?.pose?.roll).toBeCloseTo(Math.PI);
    expect(reading.b?.pose?.pitch).toBeCloseTo(-0.1);
    expect(reading.b?.pose?.roll).toBeCloseTo(0);
    expect(sampleMotion(a.samples, 0.025, false).pose).toEqual(reading.a?.pose);
    expect(controller.sample(0.075).a?.pose?.roll).toBeUndefined();
    expect(controller.sample(0.2).a).toBeNull();
    expect(controller.sample(0.2, true).a?.pose?.pitch).toBeCloseTo(0.2);
    controller.seekFrame("b", 1);
    expect(controller.getSnapshot().b?.pose?.pitch).toBe(-0.2);
    expect(controller.getSnapshot().b?.pose?.roll).toBe(-0.1);
  } finally { controller.dispose(); }
});
test("coalesced ticks keep every pedal reading in arrival order", () => {
  const replay = recordedLap(0.15, time => time * 20).replay;
  replay.envelopes.forEach((frame, index) => frame.values.push({ semanticId: "inputs.accel", value: [255, 194, 125, 0][index]! }));
  // Frames 1 and 2 share one source clock tick; frame 2 adds a newer pedal reading only.
  replay.envelopes[2]!.observedAt = { ...replay.envelopes[1]!.observedAt };
  const prepared = prepareSpectateLap(replay);
  expect(prepared.samples.map(sample => sample.values["inputs.accel"])).toEqual([255, 125, 0]);
  expect(prepared.samples[1]!.inputTicks?.map(values => values["inputs.accel"])).toEqual([194, 125]);
  expect(prepared.samples[0]!.inputTicks).toBeUndefined();
});

test("opponent render pose omits native height while source values remain intact", () => {
  const playerReplay = recordedLap(0.1, (time) => time * 20).replay;
  const opponentFrames = recordedLap(0.1, (time) => time * 20).replay.envelopes;
  for (const [index, frame] of opponentFrames.entries()) {
    frame.simulator = "lmu";
    frame.sequence = index + 1;
    frame.values = [
      { semanticId: "motion.position-x", value: index },
      { semanticId: "motion.position-y", value: 2 + index * 3 },
      { semanticId: "motion.position-z", value: index * 2 },
      { semanticId: "motion.yaw", value: 0.5 },
    ];
  }
  const opponent: OpponentSemanticLapTelemetry = {
    opponentLapId: "native-height",
    sourceRevision: "source-revision",
    requestedSemanticIds: ["motion.position-x", "motion.position-y", "motion.position-z", "motion.yaw"],
    envelopes: opponentFrames,
  };
  const playerFrames = playerReplay.envelopes;
  playerFrames.forEach((frame, index) => {
    frame.values = [
      { semanticId: "motion.position-x", value: index },
      { semanticId: "motion.position-y", value: 2 + index * 3 },
      { semanticId: "motion.position-z", value: index * 2 },
      { semanticId: "motion.yaw", value: 0.5 },
    ];
  });
  const player = prepareSpectateLap(playerReplay);
  const preparedOpponent = prepareSpectateLap(opponent);
  expect(sampleLap(preparedOpponent, 0.025, false)?.pose?.y).toBe(0);
  const controller = createSpectateController(player, preparedOpponent);
  try {
    expect(controller.sample(0).b?.pose?.y).toBe(0);
    expect(controller.sample(0).b?.values["motion.position-y"]).toBe(2);
    expect(controller.sample(0.025).b?.pose?.y).toBe(0);
    expect(controller.sample(0.025).b?.values["motion.position-y"]).toBeCloseTo(3.5);
    expect(opponent.envelopes.map((frame) => frame.values.find((value) => value.semanticId === "motion.position-y")?.value))
      .toEqual([2, 5, 8]);
    expect(controller.sample(0).a?.pose?.y).toBe(2);
    expect(controller.sample(0.025).a?.pose?.y).toBeCloseTo(3.5);
  } finally { controller.dispose(); }
});
test("non-LMU opponent replay retains native elevation", () => {
  const replay = recordedLap(0.1, (time) => time * 20).replay;
  replay.envelopes.forEach((frame, index) => {
    frame.values = [
      { semanticId: "motion.position-x", value: index },
      { semanticId: "motion.position-y", value: 2 + index * 3 },
      { semanticId: "motion.position-z", value: index * 2 },
      { semanticId: "motion.yaw", value: 0.5 },
    ];
  });
  const opponent: OpponentSemanticLapTelemetry = {
    opponentLapId: "other-game",
    sourceRevision: "source-revision",
    requestedSemanticIds: [],
    envelopes: replay.envelopes,
  };
  const controller = createSpectateController(prepareSpectateLap(opponent), null);
  try {
    expect(controller.sample(0.025).a?.pose?.y).toBeCloseTo(3.5);
  } finally { controller.dispose(); }
});
test("opponent partial interval uses observed time, exact source frames, and preserves gaps", () => {
  const envelopes = recordedLap(5.4, (time) => time * 20).replay.envelopes.slice(0, 28);
  envelopes.forEach((frame, index) => {
    frame.simulator = "lmu";
    frame.sequence = index + 1;
    frame.observedAt = { domain: "session", milliseconds: 100_000 + index * 200 };
    frame.values = [
      { semanticId: "timing.current-lap", value: 3152 + index * 0.2 },
      { semanticId: "motion.position-x", value: index },
      { semanticId: "motion.position-y", value: 1 },
      { semanticId: "motion.position-z", value: index * 2 },
      { semanticId: "motion.yaw", value: 0.5 },
      { semanticId: "motion.speed", value: 40 + index },
    ];
  });
  const opponent: OpponentSemanticLapTelemetry = {
    opponentLapId: "partial-source-interval",
    sourceRevision: "source-revision",
    requestedSemanticIds: ["motion.position-x", "motion.position-y", "motion.position-z", "motion.yaw", "motion.speed"],
    envelopes,
  };
  const prepared = prepareSpectateLap(opponent);
  expect(prepared.duration).toBeCloseTo(5.4);
  expect(prepared.samples[0]!.time).toBe(0);
  expect(prepared.samples[0]!.values["timing.current-lap"]).toBe(3152);
  const controller = createSpectateController(prepared, null);
  try {
    expect(controller.getSnapshot().a?.pose).toEqual({ x: 0, y: 0, z: 0, yaw: 0.5 });
    expect(controller.getSnapshot().a?.values["motion.speed"]).toBe(40);
    expect(controller.getSnapshot().a?.values["inputs.throttle"]).toBeUndefined();
    expect(controller.sample(0.1).a?.pose?.x).toBeCloseTo(0.5);
    expect(controller.sample(0.1).a?.values["motion.speed"]).toBeCloseTo(40.5);
    expect(controller.sample(0.2).a?.pose?.x).toBeCloseTo(1);
    controller.seekFrame("a", 7);
    expect(controller.getSnapshot().time).toBeCloseTo(1.4);
    expect(controller.getSnapshot().a?.pose).toEqual({ x: 7, y: 0, z: 14, yaw: 0.5 });
    expect(controller.getSnapshot().a?.values["motion.speed"]).toBe(47);
    controller.scrub(2.2);
    expect(controller.getSnapshot().a?.pose).toEqual({ x: 11, y: 0, z: 22, yaw: 0.5 });
  } finally { controller.dispose(); }
  const gappedFrames = envelopes.map((frame, index) => ({
    ...frame,
    sequence: index < 2 ? index + 1 : index + 3,
    observedAt: { domain: "session" as const, milliseconds: 100_000 + (index < 2 ? index * 200 : 600 + (index - 2) * 200) },
    values: frame.values.map((value) => value.semanticId === "timing.current-lap" && index >= 2
      ? { ...value, value: 3152 + 0.6 + (index - 2) * 0.2 }
      : value),
  }));
  const gapped = prepareSpectateLap({ ...opponent, envelopes: gappedFrames });
  const sequenceHole = envelopes.slice(0, 3).map((frame, index) => ({
    ...frame,
    sequence: index === 2 ? 4 : index + 1,
    observedAt: { domain: "session" as const, milliseconds: 100_000 + index * 200 },
  }));
  const sequenceGap = prepareSpectateLap({ ...opponent, envelopes: sequenceHole });
  expect(sequenceGap.samples[1]!.time).toBeCloseTo(0.2);
  expect(sequenceGap.samples[2]!.time).toBeCloseTo(0.4);
  expect(sequenceGap.samples[1]!.run).not.toBe(sequenceGap.samples[2]!.run);
  expect(gapped.samples[1]!.run).not.toBe(gapped.samples[2]!.run);
  const player = prepareSpectateLap({ lapId: 1, requestedSemanticIds: [], envelopes: gappedFrames });
  expect(player.samples[1]!.run).not.toBe(player.samples[2]!.run);
});

test("opponent segment seeks interpolate native scoring cadence but never cross missing observations", () => {
  const replay: OpponentSemanticLapTelemetry = {
    opponentLapId: "native-scoring-distance",
    sourceRevision: "source-revision",
    requestedSemanticIds: ["timing.distance-traveled"],
    envelopes: [0, 1, 2, 4].map((index) => ({
      sequence: index + 1,
      simulator: "lmu",
      observedAt: { domain: "session", milliseconds: 100_000 + index * 200 },
      receivedAt: { domain: "session", milliseconds: 100_000 + index * 200 },
      values: [{ semanticId: "timing.distance-traveled", value: 2000 + index * 10 }],
    })),
  };
  const controller = createSpectateController(prepareSpectateLap(replay), null);
  try {
    controller.seekDistance(5, true);
    expect(controller.getSnapshot().time).toBeCloseTo(0.1);
    controller.seekDistance(30, true);
    expect(controller.getSnapshot().time).toBeCloseTo(0.1);
    controller.seekDistance(40, true);
    expect(controller.getSnapshot().time).toBeCloseTo(0.8);
  } finally { controller.dispose(); }
});
test("seekGeneration changes only for explicit time discontinuities", () => {
  const controller = createSpectateController(recordedLap(1, time => time * 20), null);
  try {
    const initial = controller.getSnapshot().seekGeneration;
    const generation = controller.getSnapshot().generation;
    controller.setSpeed(2);
    controller.setPositionLock(true);
    expect(controller.getSnapshot().generation).toBeGreaterThan(generation);
    expect(controller.getSnapshot().seekGeneration).toBe(initial);
    controller.seekFrame("a", 10);
    expect(controller.getSnapshot().seekGeneration).toBe(initial + 1);
    controller.scrub(0.25);
    expect(controller.getSnapshot().seekGeneration).toBe(initial + 2);
    controller.seekDistance(20);
    expect(controller.getSnapshot().seekGeneration).toBe(initial + 3);
    controller.seekDistance(21);
    controller.seekFrame("a", -1);
    expect(controller.getSnapshot().seekGeneration).toBe(initial + 3);
  } finally { controller.dispose(); }
});

test("single replay preserves gaps and supports seeking without native distance", () => {
  const replay = recordedLap(1, (time) => time * 20).replay;
  replay.envelopes = replay.envelopes.filter((_, index) => index < 4 || index > 12);
  const prepared = prepareSpectateLap(replay);
  expect(prepared.hasProgress).toBe(false);
  const controller = createSpectateController(prepared, null);
  try {
    expect(controller.sample(0.4, false).a).toBeNull();
    controller.seekFrame("a", 5);
    expect(controller.getSnapshot().a?.pose?.x).toBeCloseTo(14);
    expect(controller.getSnapshot().a?.distance).toBeNull();
  } finally { controller.dispose(); }
});


test("native insight indices seek either lap without confusing aligned or sequence indices", () => {
  const a = recordedLap(1, (time) => time * 100);
  const b = recordedLap(2, (time) => time * 50);
  const controller = createSpectateController(a, b);
  try {
    controller.seekFrame("b", 20);
    expect(controller.getSnapshot().positionLock).toBe(true);
    expect(controller.getSnapshot().time).toBeCloseTo(0.5);
    expect(controller.getSnapshot().b?.time).toBeCloseTo(1);
    controller.seekFrame("a", 5);
    expect(controller.getSnapshot().a?.time).toBeCloseTo(0.25);
    controller.setPositionLock(false);
    controller.seekFrame("b", 20);
    expect(controller.getSnapshot().time).toBeCloseTo(1);
    expect(controller.getSnapshot().b?.pose?.x).toBeCloseTo(50);
  } finally { controller.dispose(); }
});

test("B insight events on a plateau or outside A coverage fall back to native time", () => {
  const a = recordedLap(1, (time) => time * 100);
  for (const b of [
    recordedLap(2, (time) => time <= 0.5 ? time * 100 : time <= 1.5 ? 50 : 50 + (time - 1.5) * 100),
    recordedLap(2, (time) => time * 200),
  ]) {
    const controller = createSpectateController(a, b);
    try {
      controller.seekFrame("b", 20);
      expect(controller.getSnapshot().positionLock).toBe(false);
      expect(controller.getSnapshot().b?.time).toBeCloseTo(1);
    } finally { controller.dispose(); }
  }
});

test.each(["a", "b"] as const)("coalesced %s frame seeks release position lock without borrowing another frame's distance", (side) => {
  const a = recordedLap(1, (time) => time * 100);
  const b = recordedLap(1, (time) => time * 50);
  const selected = side === "a" ? a : b;
  const frame = selected.replay.envelopes[4]!;
  selected.samples[5]!.time = selected.samples[4]!.time;
  selected.samples = selected.samples.filter((_, index) => index !== 4);
  const controller = createSpectateController(a, b);
  try {
    controller.seekFrame(side, 4);
    const snapshot = controller.getSnapshot();
    expect(snapshot.positionLock).toBe(false);
    expect(snapshot.time).toBeCloseTo(0.2);
    expect(snapshot[side]?.frame).toBe(frame);
    expect(snapshot[side]?.pose?.x).toBe(side === "a" ? 20 : 10);
    expect(snapshot[side]?.distance).toBeNull();
    expect(snapshot[side]?.exactFrame).toBe(true);
    expect(snapshot[side === "a" ? "b" : "a"]?.time).toBeCloseTo(0.2);
    controller.scrub(0.2);
    expect(controller.getSnapshot()[side]?.distance).toBe(side === "a" ? 25 : 12.5);
    expect(controller.getSnapshot()[side]?.exactFrame).toBeUndefined();
    controller.setPositionLock(true);
    controller.seekFrame(side, 6);
    expect(controller.getSnapshot().positionLock).toBe(true);
    expect(controller.getSnapshot().a?.distance).toBeCloseTo(controller.getSnapshot().b!.distance!);
  } finally { controller.dispose(); }
});

test("insight seek handles coalesced ticks, excluded tails, and invalid indices", () => {
  const a = recordedLap(1, (time) => time * 100);
  a.samples[5]!.time = a.samples[4]!.time;
  a.samples = a.samples.filter((_, index) => index !== 4 && index !== 20);
  const controller = createSpectateController(a, a);
  try {
    controller.seekFrame("a", 4);
    expect(controller.getSnapshot().time).toBeCloseTo(0.2);
    expect(controller.getSnapshot().a?.frame).toBe(a.replay.envelopes[4]);
    expect(controller.getSnapshot().a?.values["motion.position-x"]).toBe(20);
    expect(controller.getSnapshot().a?.pose?.x).toBe(20);
    controller.scrub(0.2);
    expect(controller.getSnapshot().a?.frame).toBe(a.replay.envelopes[5]);
    expect(controller.getSnapshot().a?.values["motion.position-x"]).toBe(25);
    controller.seekFrame("a", 20);
    expect(controller.getSnapshot().time).toBeCloseTo(0.95);
    controller.seekFrame("a", -1);
    controller.seekFrame("a", 100);
    expect(controller.getSnapshot().time).toBeCloseTo(0.95);
  } finally { controller.dispose(); }
});

test("worker hydration adds detail without losing the locked selected frame", async () => {
  const a = recordedLap(2, time => Math.min(time * 100, 50));
  const b = recordedLap(2, time => time * 50);
  const controller = createSpectateController(a, b);
  const actions: number[] = [];
  const motion = structuredClone({ a, b });
  for (const sample of motion.a.samples) delete sample.values["tires.test"];
  const worker = createRendererPlayback(motion, structuredClone(controller.getPlaybackUpdate()), 700, message => {
    if (message.type === "controller-action") actions.push(message.id);
  });
  try {
    const seek = worker.controller.seekFrame("b", 20);
    controller.seekFrame("b", 20);
    const selected = controller.getPlaybackUpdate();
    worker.acknowledge(actions[0]!, structuredClone({
      ...selected,
      snapshot: { ...selected.snapshot, playing: true, speed: 2 },
      frameAnchor: 1000,
    }));
    await seek;
    expect(worker.controller.getFrameSnapshot(335).a?.values["tires.test"]).toBeUndefined();
    worker.updateTelemetry(structuredClone({ a, b }));
    const paint = worker.controller.getFrameSnapshot(335);
    expect(paint.time).toBeCloseTo(0.57);
    expect((paint.a?.values["tires.test"] as number[] | undefined)?.[0]).toBeCloseTo(0.57);
    expect(paint.b?.time).toBe(1);
    expect(paint.b?.distance).toBe(paint.a?.distance);
    expect(paint.b?.frame?.sequence).toBe(b.replay.envelopes[20]!.sequence);
    expect(paint.b?.exactFrame).toBe(true);
    expect(paint.seekGeneration).toBe(selected.snapshot.seekGeneration);

    worker.controller.pause();
    const pending = worker.controller.getSnapshot();
    expect(pending.playing).toBe(false);
    expect(worker.controller.getFrameSnapshot(400)).toBe(pending);
    controller.pause();
    worker.acknowledge(actions[1]!, structuredClone(controller.getPlaybackUpdate()));
    expect(worker.controller.getFrameSnapshot(500)).toEqual(controller.getSnapshot());
    expect(worker.controller.getFrameSnapshot(500).b?.exactFrame).toBeUndefined();
  } finally {
    worker.dispose();
    controller.dispose();
  }
});

test("seek transitions ease symmetrically and retarget from displayed time", () => {
  const originalRequest = globalThis.requestAnimationFrame,
    originalCancel = globalThis.cancelAnimationFrame,
    originalPerformance = Object.getOwnPropertyDescriptor(globalThis, "performance");
  let now = 0,
    nextFrame = 1;
  const frames = new Map<number, FrameRequestCallback>();
  globalThis.requestAnimationFrame = (callback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => now } });
  const tick = (timestamp: number) => {
    now = timestamp;
    const [id, callback] = frames.entries().next().value!;
    frames.delete(id);
    callback(timestamp);
  };
  const a = lap(10, time => time);
  const b = lap(10, time => time * 2);
  const controller = createSpectateController(a, b, undefined, 1000);
  const worker = createRendererPlayback(structuredClone({ a, b }), structuredClone(controller.getPlaybackUpdate()), 200, () => {});
  const unsubscribe = controller.subscribe(() => worker.update(structuredClone(controller.getPlaybackUpdate())));
  try {
    controller.setActive(true);
    controller.seekDistance(10);
    tick(0);
    tick(300);
    const forwardEarly = controller.getSnapshot().time;
    expect(forwardEarly).toBeCloseTo(0.625);
    expect(controller.getFrameSnapshot(450).time).toBeCloseTo(2.109375);
    expect(controller.getFrameSnapshot(450).a?.pose?.x).toBeCloseTo(2.109375);
    const paint = worker.controller.getFrameSnapshot(250);
    expect(paint.time).toBeCloseTo(2.109375);
    expect(paint.a?.pose?.x).toBeCloseTo(2.109375);
    expect(paint.b?.time).toBeCloseTo(1.0546875);
    expect(paint.b?.distance).toBeCloseTo(2.109375);
    expect(worker.controller.getSnapshot().time).toBeCloseTo(0.625);
    controller.setPositionLock(false);
    expect(worker.controller.getFrameSnapshot(250).b?.time).toBeCloseTo(paint.time);
    controller.setPositionLock(true);
    expect(controller.getSnapshot().time).toBeCloseTo(0.625);
    tick(600);
    expect(controller.getSnapshot().time).toBeCloseTo(5);
    tick(900);
    const forwardLate = controller.getSnapshot().time;
    expect(forwardLate).toBeCloseTo(9.375);
    expect(forwardEarly).toBeLessThan(2.5);
    expect(forwardLate).toBeGreaterThan(7.5);
    tick(1200);
    expect(controller.getSnapshot().time).toBe(10);
    expect(controller.getSnapshot().seeking).toBe(false);

    controller.play();
    expect(controller.getFrameSnapshot(1250).a?.pose?.x).toBeCloseTo(0.05);
    expect(worker.controller.getFrameSnapshot(990).time).toBe(0);
    expect(worker.controller.getFrameSnapshot(1050).time).toBeCloseTo(0.05);
    expect(controller.getSnapshot().time).toBe(0);
    now = 1225;
    controller.setSpeed(2);
    expect(worker.controller.getFrameSnapshot(1050).time).toBeCloseTo(0.075);
    now = 1250;
    controller.pause();
    expect(controller.getSnapshot().time).toBeCloseTo(0.075);
    expect(controller.getFrameSnapshot(1290).time).toBeCloseTo(0.075);
    expect(worker.controller.getFrameSnapshot(1090).time).toBeCloseTo(0.075);
    controller.scrub(10);
    now = 1300;
    controller.seekDistance(0);
    tick(1300);
    tick(1600);
    const backwardEarly = controller.getSnapshot().time;
    expect(backwardEarly).toBeCloseTo(9.375);
    expect(worker.controller.getFrameSnapshot(1700).time).toBeCloseTo(5);
    tick(1900);
    expect(controller.getSnapshot().time).toBeCloseTo(5);
    tick(2200);
    const backwardLate = controller.getSnapshot().time;
    expect(backwardLate).toBeCloseTo(0.625);
    expect(backwardEarly).toBeGreaterThan(7.5);
    expect(backwardLate).toBeLessThan(2.5);
    tick(2500);
    expect(controller.getSnapshot().time).toBe(0);
    expect(controller.getSnapshot().seeking).toBe(false);

    controller.seekDistance(10);
    tick(2501);
    tick(2801);
    const beforeRetarget = controller.getSnapshot().time;
    controller.seekDistance(0);
    expect(controller.getSnapshot().time).toBe(beforeRetarget);
    tick(2801.5);
    expect(controller.getSnapshot().time).toBeCloseTo(beforeRetarget);
    controller.pause();
    expect(controller.getSnapshot().seeking).toBe(false);
    expect(frames.size).toBe(0);
  } finally {
    controller.dispose();
    unsubscribe();
    worker.dispose();
    globalThis.requestAnimationFrame = originalRequest;
    globalThis.cancelAnimationFrame = originalCancel;
    if (originalPerformance) Object.defineProperty(globalThis, "performance", originalPerformance);
    else Reflect.deleteProperty(globalThis, "performance");
  }
});

test("a non-immediate frame seek glides and lands on the exact frame", () => {
  const originalRequest = globalThis.requestAnimationFrame,
    originalCancel = globalThis.cancelAnimationFrame,
    originalPerformance = Object.getOwnPropertyDescriptor(globalThis, "performance");
  let now = 0,
    pending: FrameRequestCallback | null = null;
  globalThis.requestAnimationFrame = (callback) => {
    pending = callback;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {
    pending = null;
  };
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => now } });
  const tick = (timestamp: number) => {
    now = timestamp;
    const callback = pending!;
    pending = null;
    callback(timestamp);
  };
  const a = recordedLap(10, time => time);
  const last = a.replay.envelopes.length - 1;
  const controller = createSpectateController(a, null, undefined, 1000);
  try {
    controller.setActive(true);
    controller.seekFrame("a", last, false);
    expect(controller.getSnapshot().time).toBe(0);
    expect(controller.getSnapshot().seeking).toBe(true);
    tick(600);
    expect(controller.getSnapshot().time).toBeCloseTo(5);
    expect(controller.getSnapshot().a?.exactFrame).toBeUndefined();
    tick(1200);
    expect(controller.getSnapshot().time).toBe(10);
    expect(controller.getSnapshot().seeking).toBe(false);
    expect(controller.getSnapshot().a?.frame).toBe(a.replay.envelopes[last]);
    expect(controller.getSnapshot().a?.exactFrame).toBe(true);

    controller.seekFrame("a", 0);
    expect(controller.getSnapshot().time).toBe(0);
    expect(controller.getSnapshot().seeking).toBe(false);
  } finally {
    controller.dispose();
    globalThis.requestAnimationFrame = originalRequest;
    globalThis.cancelAnimationFrame = originalCancel;
    if (originalPerformance) Object.defineProperty(globalThis, "performance", originalPerformance);
    else Reflect.deleteProperty(globalThis, "performance");
  }
});

describe("Spectate native sampling", () => {
  test("F1 held motion packets do not freeze then accelerate cars or locked progress", () => {
    const times = [0, 0.02, 0.04, 0.06, 0.08];
    const positions = [0, 2, 2, 6, 8];
    const recording = (z: number): SemanticLapTelemetry => ({
      lapId: z + 1, requestedSemanticIds: [],
      envelopes: times.map((time, index) => ({
        sequence: index, simulator: "f1-2025",
        observedAt: { domain: "session", milliseconds: time * 1000 },
        receivedAt: { domain: "session", milliseconds: time * 1000 },
        values: Object.entries({
          "timing.current-lap": time, "motion.position-x": positions[index],
          "motion.position-z": z, "motion.yaw": Math.PI / 2,
          "motion.speed": 100, "inputs.brake": index === 2 ? 75 : 0,
        }).map(([semanticId, value]) => ({ semanticId, value, state: "ok", freshness: "fresh" })),
      })),
    });
    const comparison = { traces: {
      distance: [0, 2, 4, 6, 8], elapsedTimeA: times, elapsedTimeB: times,
      positionXA: [0, 2, 4, 6, 8], positionZA: times.map(() => 0),
      positionXB: [0, 2, 4, 6, 8], positionZB: times.map(() => 5),
    } } as unknown as ComparisonData;
    const a = prepareSpectateLap(recording(0), comparison, "a");
    const b = prepareSpectateLap(recording(5), comparison, "b");
    const controller = createSpectateController(a, b);
    try {
      for (const lock of [false, true]) {
        controller.setPositionLock(lock);
        for (const time of [0.025, 0.03, 0.04, 0.05, 0.055]) {
          const reading = controller.sample(time);
          expect(reading.a?.pose?.x).toBeCloseTo(time * 100);
          expect(reading.b?.pose?.x).toBeCloseTo(time * 100);
          expect(reading.a?.distance).toBeCloseTo(time * 100);
        }
      }
      expect(controller.sample(0.04).a?.values["inputs.brake"]).toBe(75);
      expect(a.samples[2]?.values["motion.position-x"]).toBe(2);
    } finally { controller.dispose(); }
    for (const scenario of ["stopped", "missing", "gap"] as const) {
      const replay = recording(0);
      const held = replay.envelopes[2]!;
      if (scenario === "stopped") held.values.find((value) => value.semanticId === "motion.speed")!.value = 0;
      if (scenario === "missing") held.values.find((value) => value.semanticId === "motion.position-x")!.freshness = "stale";
      if (scenario === "gap") {
        for (const frame of replay.envelopes.slice(3)) frame.values.find((value) => value.semanticId === "timing.current-lap")!.value = Number(frame.values[0]!.value) + 1;
      }
      const prepared = prepareSpectateLap(replay, comparison, "a");
      const checked = createSpectateController(prepared, prepared);
      checked.setPositionLock(false);
      try {
        if (scenario === "stopped") expect(checked.sample(0.04).a?.pose?.x).toBe(2);
        else if (scenario === "missing") expect(checked.sample(0.04).a?.pose).toBeNull();
        else expect(checked.sample(0.5).a).toBeNull();
      } finally { checked.dispose(); }
    }
  });
  test("quantized aligned clocks do not amplify B motion or its input traces", () => {
    const distance = Array.from({ length: 11 }, (_, index) => index);
    const comparison = { traces: {
      distance, elapsedTimeA: distance.map((value) => value / 100),
      elapsedTimeB: [0, 0, 0, 0.025, 0.025, 0.05, 0.05, 0.05, 0.075, 0.075, 0.1],
      positionXA: distance, positionZA: distance.map(() => 0),
      positionXB: distance, positionZB: distance.map(() => 5),
    } } as unknown as ComparisonData;
    const recording = (z: number): SemanticLapTelemetry => ({
      lapId: z + 1, requestedSemanticIds: [],
      envelopes: [0, 0.025, 0.05, 0.075, 0.1].map((time, index) => ({
        sequence: 200 + index * 11, simulator: "f1-2025",
        observedAt: { domain: "session", milliseconds: time * 1000 },
        receivedAt: { domain: "session", milliseconds: time * 1000 },
        values: [
          { semanticId: "timing.current-lap", value: time, state: "ok", freshness: "fresh" },
          { semanticId: "motion.position-x", value: time * 100, state: "ok", freshness: "fresh" },
          { semanticId: "motion.position-z", value: z, state: "ok", freshness: "fresh" },
          { semanticId: "motion.yaw", value: 0, state: "ok", freshness: "fresh" },
          { semanticId: "inputs.accel", value: time * 1000, state: "ok", freshness: "fresh" },
        ],
      })),
    });
    const a = prepareSpectateLap(recording(0), comparison, "a");
    const b = prepareSpectateLap(recording(5), comparison, "b");
    const controller = createSpectateController(a, b);
    expect(controller.getSnapshot().positionLock).toBe(true);
    for (const time of [0.01, 0.02, 0.04, 0.06, 0.08, 0.09]) {
      const readings = controller.sample(time);
      expect(readings.b?.time).toBeCloseTo(time);
      expect(readings.b?.distance).toBeCloseTo(readings.a!.distance!);
      expect(readings.b?.pose?.x).toBeCloseTo(readings.a!.pose!.x);
      expect(readings.b?.pose?.z).toBe(5);
      expect(readings.b?.values["inputs.accel"]).toBeCloseTo(time * 1000);
    }
    controller.dispose();
  });
  test("omits raw, derived, wear, and delta charts when source samples have no usable values", () => {
    const a = lap(1, (time) => time * 100),
      b = lap(1, (time) => time * 100);
    for (const recording of [a, b]) recording.samples = recording.samples.map((sample) => ({ ...sample, values: {} }));
    const pair: SpectatePair = {
      gameId: "fm-2023",
      a,
      b,
      comparison: { traces: { distance: [] }, timeDelta: [] } as unknown as ComparisonData,
    };
    expect(buildSpectateChannels(pair)).toEqual([]);
  });
  test("supported wear rates retain native A/B time and suspension bias keeps wheel components", () => {
    const a = lap(1, (time) => time * 100),
      b = lap(2, (time) => time * 50);
    for (const [index, recording] of [a, b].entries())
      recording.samples = recording.samples.map((sample) => ({
        ...sample,
        values: { ...sample.values, "tires.tire-wear": [0, 1, 2, 3].map((wheel) => sample.time * (index + 1) * 0.01 + wheel * 0.01), "suspension.norm-suspension-travel": [0.1, 0.2, 0.3, 0.4] },
      }));
    const pair: SpectatePair = { gameId: "fm-2023", a, b, comparison: { traces: { distance: [0, 100] }, timeDelta: [0, 1] } as unknown as ComparisonData };
    const channels = buildSpectateChannels(pair);
    const wear = channels.find((channel) => channel.id === "derived.tireWearRate")!;
    const compression = channels.find((channel) => channel.id === "derived.suspensionCompressionBias")!;
    expect(wear?.components.map((component) => component.label)).toEqual(["FL", "FR", "RL", "RR"]);
    const controller = createSpectateController(a, b);
    const reading = controller.sample(0.5);
    expect(reading.b?.time).toBeCloseTo(1);
    expect(channelValue(reading.a, wear, "0", "a")).toBeCloseTo(0.01);
    expect(channelValue(reading.b, wear, "0", "b")).toBeCloseTo(0.02);
    expect(channelValue(reading.a, compression, "front")).toBeCloseTo(0.3);
    expect(channelValue(reading.a, compression, "left")).toBeCloseTo(0.4);
    expect(channelValue({ ...reading.a!, values: {} }, wear, "0")).toBeNull();
    controller.dispose();
  });
  test("comparison delta keeps A-minus-B distance semantics even when elapsed clocks match", () => {
    const channel: SpectateChannel = {
      id: "comparison.time-delta",
      label: "Delta",
      unit: "s",
      components: [{ key: "", label: "" }],
      derived: "delta",
      delta: { distance: [0, 50, 100], values: [0, 1, 3] },
    };
    const reading = { time: 10, distance: 75, pose: null, values: {} };
    expect(channelValue(reading, channel, "")).toBe(2);
    expect(channelValue({ ...reading, time: 20 }, channel, "")).toBe(2);
    expect(channelValue({ ...reading, distance: 101 }, channel, "")).toBeNull();
    expect(channelValue(null, channel, "")).toBeNull();
  });
  test("locked B uses its own earliest arrival; changing alignment preserves master seconds", () => {
    const controller = createSpectateController(
      lap(1, (time) => time * 100),
      lap(2, (time) => time * 50),
    );
    controller.scrub(0.5);
    expect(controller.getSnapshot().duration).toBe(2);
    expect(controller.getSnapshot().a?.time).toBeCloseTo(0.5);
    expect(controller.getSnapshot().b?.time).toBeCloseTo(1);
    expect(controller.getSnapshot().b?.distance).toBeCloseTo(50);
    controller.setPositionLock(false);
    expect(controller.getSnapshot().time).toBe(0.5);
    expect(controller.getSnapshot().b?.time).toBeCloseTo(0.5);
    expect(controller.getSnapshot().b?.distance).toBeCloseTo(25);
    controller.scrub(1.5);
    expect(controller.getSnapshot().a?.pose?.x).toBe(100);
    expect(controller.sample(1.5).a).toBeNull();
    controller.dispose();
  });

  test("plateaus map to earliest arrival and retain the valid departure interval", () => {
    const controller = createSpectateController(
      lap(1, (time) => time * 100),
      lap(2, (time) => (time <= 0.5 ? time * 100 : time <= 1.5 ? 50 : 50 + (time - 1.5) * 100)),
    );
    controller.scrub(0.5);
    expect(controller.getSnapshot().b?.time).toBeCloseTo(0.5);
    controller.scrub(0.525);
    expect(controller.getSnapshot().b?.time).toBeCloseTo(1.525);
    controller.dispose();
  });

  test("heading takes shortest path, gears and deployment modes stay discrete, native wheel components stay distinct", () => {
    const controller = createSpectateController(
      lap(1, (time) => time * 100),
      lap(1, (time) => time * 100),
    );
    const reading = controller.sample(0.025).a!;
    expect(Math.abs(reading.pose!.yaw)).toBeCloseTo(Math.PI);
    expect(reading.values["inputs.gear"]).toBe(2);
    expect(reading.values["fuel.ers-deploy-mode"]).toBe(1);
    expect(controller.sample(0.05).a?.values["fuel.ers-deploy-mode"]).toBe(3);
    expect(reading.values["tires.test"]).toEqual([0.025, 1.025, 2.025, 3.025]);
    controller.dispose();
  });

  test("missing runs and stale channels stay gaps, including exact gap boundaries", () => {
    const a = lap(1, (time) => time * 100);
    a.samples = a.samples.filter((sample) => sample.time < 0.2 || sample.time >= 0.5);
    const controller = createSpectateController(
      a,
      lap(1, (time) => time * 100),
    );
    expect(controller.sample(0.3).a).toBeNull();
    expect(controller.sample(0.5).a?.pose?.x).toBe(50);
    expect(controller.sample(-0.1).a).toBeNull();
    expect(controller.sample(1.1).a).toBeNull();
    controller.dispose();
  });

  test("semantic sequences are not original packet offsets; reset never fabricates a second lap", () => {
    const times = [0, 0.05, 0.1, 0.15, 0.02];
    const replay: SemanticLapTelemetry = {
      lapId: 1,
      requestedSemanticIds: [],
      envelopes: times.map((time, index) => ({
        sequence: 1000 + index * 10,
        simulator: "fm-2023",
        observedAt: { domain: "session", milliseconds: index * 50 },
        receivedAt: { domain: "session", milliseconds: index * 50 },
        values: [
          { semanticId: "timing.current-lap", value: time, state: "ok", freshness: "fresh" },
          { semanticId: "motion.position-x", value: index * 10, state: "ok", freshness: "fresh" },
          { semanticId: "motion.position-z", value: 10, state: "ok", freshness: "fresh" },
          { semanticId: "motion.yaw", value: 0, state: "ok", freshness: "fresh" },
          { semanticId: "timing.distance-traveled", value: index * 12, state: "ok", freshness: "fresh" },
          { semanticId: "motion.speed", value: 50, state: "ok", freshness: index === 1 ? "stale" : "fresh" },
          { semanticId: "fuel.ers-deploy-mode", value: index < 2 ? "2" : "3", state: "ok", freshness: index === 1 ? "stale" : "fresh" },
        ],
      })),
    };
    const comparison = { traces: { elapsedTimeA: [0, 0.05, 0.1, 0.15], distance: [0, 10, 20, 30], sourceIndicesA: [200, 400, 600, 800] } } as unknown as ComparisonData;
    const a = prepareSpectateLap(replay, comparison, "a");
    expect(a.samples.map((sample) => sample.distance)).toEqual([0, 10, 20, 30]);
    expect(a.duration).toBeCloseTo(0.15);
    const controller = createSpectateController(a, a);
    expect(controller.sample(0.025).a?.values["motion.speed"]).toBeNull();
    expect(controller.sample(0.05).a?.pose?.x).toBe(10);
    expect(controller.sample(0.025).a?.values["fuel.ers-deploy-mode"]).toBe("2");
    expect(controller.sample(0.05).a?.values["fuel.ers-deploy-mode"]).toBeNull();
    expect(controller.sample(0.1).a?.values["fuel.ers-deploy-mode"]).toBe("3");
    controller.dispose();
  });
});

describe("iRacing Spectate scene geometry", () => {
  const projection = {
    points: [{ x: 0, z: 0 }, { x: 0, z: 100 }, { x: 100, z: 100 }, { x: 100, z: 0 }, { x: 0, z: 0 }],
    source: "official-svg" as const, units: "m" as const, start: "start-finish" as const, direction: "forward" as const,
  };
  const comparison = { traces: { distance: [0, 10, 20], elapsedTimeA: [0, 0.05, 0.1], elapsedTimeB: [0, 0.05, 0.1] } } as unknown as ComparisonData;
  const recording = (rows: Record<string, unknown>[], stale?: string): SemanticLapTelemetry => ({
    lapId: 1, requestedSemanticIds: [],
    envelopes: rows.map((row, index) => ({
      sequence: index, simulator: "iracing",
      observedAt: { domain: "session", milliseconds: index * 50 },
      receivedAt: { domain: "session", milliseconds: index * 50 },
      values: Object.entries({ "timing.current-lap": index * 0.05, ...row }).map(([semanticId, value]) => ({
        semanticId, value, state: "ok", freshness: index === 1 && semanticId === stale ? "stale" : "fresh",
      })),
    })),
  });
  test("a lap shown alone on an unknown track keeps its car in view", () => {
    const lap = prepareSpectateLap(recording([0, 0.125, 0.25].map((fraction) => ({ "timing.lap-fraction": fraction }))));
    const unplaced = placeSoloIRacingLap(lap, null);
    expect(sampleLap(unplaced, 0.05, false)?.pose).toMatchObject({ x: 0, y: 0, z: 0, yaw: 0 });
    expect(unplaced.samples.every(({ scenePose }) => scenePose?.source === "unplaced")).toBe(true);
    expect(unplaced.samples.every((sample) => spectateSamplePosition(sample) === null)).toBe(true);
    const onTrack = placeSoloIRacingLap(lap, projection);
    expect(sampleLap(onTrack, 0.05, false)?.pose).toMatchObject({ x: 0, z: 50 });
  });
  test("projects valid progress and interpolates scene pose without creating native positions", () => {
    const replay = recording([0, 0.125, 0.25].map((fraction) => ({ "timing.lap-fraction": fraction, "motion.yaw": -2 })));
    const native = prepareSpectateLap(replay, comparison, "a");
    const [a, b] = placeIRacingSpectateLaps([native, native], projection);
    expect(sampleLap(a, 0.025, false)?.pose).toEqual({ x: 0, y: 0, z: 25, yaw: 0 });
    expect(sampleLap(b, 0.05, false)?.pose).toMatchObject({ x: 0, y: 0, z: 50, yaw: 0 });
    expect(a.samples[1].values["motion.position-x"]).toBeUndefined();
    expect(a.samples[1].values["motion.yaw"]).toBe(-2);
    expect(native.samples[1].scenePose).toBeUndefined();
    const [missing] = placeIRacingSpectateLaps([native, native], null);
    expect(sampleLap(missing, 0.05, false)?.pose).toBeNull();
    const stale = prepareSpectateLap(recording([0, 0.125, 0.25].map((fraction) => ({ "timing.lap-fraction": fraction })), "timing.lap-fraction"), comparison, "a");
    const [gapped] = placeIRacingSpectateLaps([stale, stale], projection);
    expect(sampleLap(gapped, 0.025, false)?.pose).toBeNull();
    expect(sampleLap(gapped, 0.05, false)?.pose).toBeNull();
    expect(sampleLap(gapped, 0.1, false)?.pose?.z).toBe(100);
  });
  test("exact frame seeks retain measured, projected, and missing placements across coalesced ticks", () => {
    const replay = recording([
      { "motion.latitude": 53, "motion.longitude": -2 },
      { "motion.latitude": 53.0001, "motion.longitude": -2 },
      { "motion.latitude": 53.0002, "motion.longitude": -2 },
      {},
    ]);
    replay.envelopes[2]!.values.find(value => value.semanticId === "timing.current-lap")!.value = 0.05;
    const native = prepareSpectateLap(replay);
    const [placed] = placeIRacingSpectateLaps([native, native], projection);
    const controller = createSpectateController(placed, null);
    try {
      controller.seekFrame("a", 1);
      expect(controller.getSnapshot().a?.frame).toBe(replay.envelopes[1]);
      expect(controller.getSnapshot().a?.pose?.z).toBeCloseTo(-11.132, 2);
      controller.seekFrame("a", 2);
      expect(controller.getSnapshot().a?.pose?.z).toBeCloseTo(-22.264, 2);
      controller.seekFrame("a", 3);
      expect(controller.getSnapshot().a?.pose).toBeNull();
    } finally { controller.dispose(); }

    const projected = prepareSpectateLap(recording([0, 0.125, 0.25].map(fraction => ({ "timing.lap-fraction": fraction }))));
    const [placedProjected] = placeIRacingSpectateLaps([projected, projected], projection);
    const projectedController = createSpectateController(placedProjected, null);
    try {
      projectedController.seekFrame("a", 1);
      expect(projectedController.getSnapshot().a?.pose).toEqual(placedProjected.samples[1]!.scenePose);
      expect(projectedController.getSnapshot().a?.pose?.z).toBe(50);
    } finally { projectedController.dispose(); }
  });
  test("iRacing measured replay keeps map positions when recorded compass heading is absent", () => {
    const replay = recording([
      { "motion.latitude": 53, "motion.longitude": -2 },
      { "motion.latitude": 53.0001, "motion.longitude": -2 },
      { "motion.latitude": 53.0001, "motion.longitude": -1.9999 },
    ]);
    const native = prepareSpectateLap(replay, comparison, "a");
    const [placed] = placeIRacingSpectateLaps([native, native], projection);
    expect(placed.samples.every(sample => spectateSamplePosition(sample) !== null)).toBe(true);
    expect(sampleLap(placed, 0.05, false)?.pose).toMatchObject({ source: "measured", z: expect.closeTo(-11.1, 0) });
  });
  test("measured laps share one origin and missing GPS never snaps onto the reference", () => {
    const row = (latitude: number) => ({ "motion.latitude": latitude, "motion.longitude": -2, "motion.yaw-north": 0.4, "timing.lap-fraction": 0.5 });
    const a = prepareSpectateLap(recording([row(53), row(53.0001), row(53.0002)]), comparison, "a");
    const b = prepareSpectateLap(recording([row(53.0001), { "timing.lap-fraction": 0.5 }, row(53.0003)]), comparison, "b");
    const [placedA, placedB] = placeIRacingSpectateLaps([a, b], projection);
    expect(sampleLap(placedA, 0, false)?.pose).toMatchObject({ x: 0, y: 0, z: expect.closeTo(0, 6), yaw: expect.closeTo(Math.PI - 0.4, 6) });
    expect(sampleLap(placedB, 0, false)?.pose?.z).toBeCloseTo(-11.132, 2);
    expect(sampleLap(placedB, 0.05, false)?.pose).toBeNull();
    expect(sampleLap(placedB, 0.025, false)?.pose).toBeNull();
    expect(sampleLap(placedB, 0.1, false)?.pose?.z).toBeCloseTo(-33.396, 2);
  });
  test("uncalibrated mixed comparison never overlays projection-only lap on measured GPS", () => {
    const measuredRows = projection.points.map((point) => ({
      "motion.latitude": 53 + point.z / (Math.PI / 180 * 6_378_137),
      "motion.longitude": -2 + point.x / (Math.PI / 180 * 6_378_137 * Math.cos(53 * Math.PI / 180)),
      "motion.yaw-north": 0,
    }));
    const measured = prepareSpectateLap(recording(measuredRows), comparison, "a");
    const live = prepareSpectateLap(recording([0, 0.125, 0.25].map((fraction) => ({ "timing.lap-fraction": fraction }))), comparison, "b");
    const [a, b] = placeIRacingSpectateLaps([measured, live], projection);
    expect(a.samples[1].scenePose).toMatchObject({ source: "measured", x: 0, z: expect.closeTo(-100, 3) });
    expect(b.samples.every((sample) => sample.scenePose === null)).toBe(true);
    expect(b.samples[1].values["motion.position-x"]).toBeUndefined();
    expect(measured.samples[1].scenePose).toBeUndefined();
  });
  test("matches replay map handedness and keeps projected cars facing forward through a turn", () => {
    const replay = recording([0.25, 0.375, 0.5].map((fraction) => ({ "timing.lap-fraction": fraction })));
    const native = prepareSpectateLap(replay, comparison, "a");
    const [placed] = placeIRacingSpectateLaps([native, native], projection);
    const start = sampleLap(placed, 0, false)!.pose!;
    const middle = sampleLap(placed, 0.05, false)!.pose!;
    const end = sampleLap(placed, 0.1, false)!.pose!;
    // Canonical frame: increasing source X moves right; no replay mirror.
    expect(middle.x).toBe(50);
    expect(middle.z).toBe(100);
    expect(end.x).toBe(100);
    expect(Math.sin(middle.yaw)).toBeCloseTo(1);
    const dx = end.x - start.x, dz = end.z - start.z;
    expect((Math.sin(middle.yaw) * dx + Math.cos(middle.yaw) * dz) / Math.hypot(dx, dz)).toBeCloseTo(1);
    expect(native.samples[1].scenePose).toBeUndefined();
    expect(placed.samples[1].values["motion.position-x"]).toBeUndefined();
  });
  test("persisted calibration fixes geometry and GPS origin regardless of lap or pair order", () => {
    const calibrated: TrackProjection = {
      ...projection,
      boundaries: {
        leftEdge: projection.points.map(({ x, z }) => ({ x: x - 2, z })),
        rightEdge: projection.points.map(({ x, z }) => ({ x: x + 2, z })),
        centerLine: projection.points,
        pitLane: null,
        coordSystem: "iracing-map",
      },
      calibration: {
        source: "recorded-reference",
        referenceLapId: 42,
        geometryHash: "map-hash",
        origin: { latitude: 52, longitude: -1, altitude: 100 },
        alignment: { scale: 1, cos: 1, sin: 0, tx: 300, tz: -20, flipX: false, flipZ: false },
        elevationsM: [0, 4, 8, 4, 0],
        meanErrorM: 3,
      },
    };
    const first = fixedIRacingBoundaries(calibrated)!;
    const second = fixedIRacingBoundaries(calibrated)!;
    expect(first).toEqual(second);
    expect(first.centerLine[0]).toEqual({ x: 300, z: -20 });
    expect(first.vertexHeightsM).toEqual([0, 4, 8, 4, 0]);
    const lap = (lat: number, trackLat: number) => prepareSpectateLap(recording([
      { "motion.latitude": lat, "motion.longitude": -1, "identity.track.latitude": trackLat, "identity.track.longitude": -1 },
      { "motion.latitude": lat + 0.0001, "motion.longitude": -1, "identity.track.latitude": trackLat, "identity.track.longitude": -1 },
    ]), comparison, "a");
    const a = lap(52.0001, 53), b = lap(52.0002, 54);
    const [placedA, placedB] = placeIRacingSpectateLaps([a, b], calibrated);
    const [reversedB, reversedA] = placeIRacingSpectateLaps([b, a], calibrated);
    expect(placedA.samples[0]!.scenePose).toEqual(reversedA.samples[0]!.scenePose);
    expect(placedB.samples[0]!.scenePose).toEqual(reversedB.samples[0]!.scenePose);
    expect(placedA.samples[0]!.scenePose?.z).toBeCloseTo(-11.132, 2);
    expect(placedB.samples[0]!.scenePose?.z).toBeCloseTo(-22.264, 2);
    const live = prepareSpectateLap(recording([0, 0.125, 0.25].map(fraction => ({ "timing.lap-fraction": fraction }))), comparison, "b");
    const [measuredSide, projectedSide] = placeIRacingSpectateLaps([a, live], calibrated);
    expect(measuredSide.samples[0]!.scenePose).toEqual(placedA.samples[0]!.scenePose);
    expect(projectedSide.samples[1]!.scenePose).toMatchObject({ source: "lap-fraction", x: 300, z: 30 });
    expect(projectedSide.samples[1]!.values["motion.position-x"]).toBeUndefined();
    expect(fixedIRacingBoundaries(projection, true)).toBeNull();
  });
});

test("AC EVO replays through backward clock jitter and stops at the next lap", () => {
  const replay = recordedLap(0.35, time => time * 100).replay;
  // Ferrari F2004, Brands Hatch GP, lap 7. Preserve the observed 29 ms and 6 ms
  // backward ticks in a short fixture with a true reset at the end.
  const clocks = [0.141, 0.112, 0.241, 0.235, 0.341, 0.287, 0.441, 0.06];
  replay.envelopes = replay.envelopes.map((frame, index) => ({
    ...frame,
    simulator: "ac-evo",
    values: [...frame.values,
      { semanticId: "timing.current-lap", value: clocks[index] },
      { semanticId: "timing.distance-traveled", value: index * 5 },
    ],
  }));

  const acc = { ...replay, envelopes: replay.envelopes.map(frame => ({ ...frame, simulator: "acc" as const })) };
  expect(prepareSpectateLap(acc).duration).toBeCloseTo(0.1);

  const a = prepareSpectateLap(replay);
  const controller = createSpectateController(a, prepareSpectateLap(replay));
  try {
    expect(a.duration).toBeCloseTo(0.3);
    expect(a.samples.map(sample => sample.frame?.sequence)).toEqual([1010, 1030, 1050, 1060]);
    expect(controller.sample(0.3).a?.pose?.x).toBeCloseTo(30);
    expect(controller.sample(0.3).b?.pose?.x).toBeCloseTo(30);
    controller.seekFrame("a", 3);
    expect(controller.getSnapshot().a?.pose?.x).toBeCloseTo(15);
  } finally { controller.dispose(); }
});

function reducedRateReplay(simulator: "ams2" | "fm-2023" = "ams2"): SemanticLapTelemetry {
  const replay = recordedLap(1.2, time => time * 20).replay;
  let milliseconds = 0;
  replay.envelopes = replay.envelopes.map((frame, index) => {
    if (index) milliseconds += [106, 110, 107, 109][index % 4]!;
    return {
      ...frame, simulator,
      observedAt: { domain: "session", milliseconds },
      values: [...frame.values, { semanticId: "motion.speed", value: 50 + index }, { semanticId: "timing.distance-traveled", value: index * 10 }],
    };
  });
  return replay;
}

test("reduced-rate AMS2 replays interpolate normal recorded jitter in single and locked comparison playback", () => {
  const replay = reducedRateReplay();
  const a = prepareSpectateLap(replay);
  const controller = createSpectateController(a, prepareSpectateLap(replay));
  try {
    expect(controller.getSnapshot().canLock).toBe(true);
    for (let index = 1; index < a.samples.length; index++) {
      const time = (a.samples[index - 1]!.time + a.samples[index]!.time) / 2;
      const reading = controller.sample(time);
      expect(reading.a?.pose).not.toBeNull();
      expect(reading.a?.values["motion.speed"]).toBeCloseTo(49.5 + index);
      expect(reading.b?.pose).not.toBeNull();
    }
  } finally { controller.dispose(); }
});

test("reduced-rate AMS2 replays keep a missing recorded tick blank", () => {
  const replay = reducedRateReplay();
  const before = replay.envelopes[9]!.observedAt.milliseconds / 1000;
  const after = replay.envelopes[11]!.observedAt.milliseconds / 1000;
  replay.envelopes.splice(10, 1);
  const controller = createSpectateController(prepareSpectateLap(replay), null);
  try {
    expect(controller.sample((before + after) / 2).a).toBeNull();
    expect(controller.sample(before).a?.pose).not.toBeNull();
    expect(controller.sample(after).a?.pose).not.toBeNull();
  } finally { controller.dispose(); }
});

test("reduced-rate AMS2 cadence does not loosen gap handling for other simulators", () => {
  const a = prepareSpectateLap(reducedRateReplay("fm-2023"));
  const controller = createSpectateController(a, null);
  try { expect(controller.sample((a.samples[0]!.time + a.samples[1]!.time) / 2).a).toBeNull(); }
  finally { controller.dispose(); }
});

test("iRacing interpolates short capture stalls but preserves long gaps and other games", () => {
  const recording = (simulator: "iracing" | "fm-2023", gap: number) => ({
    lapId: 1, requestedSemanticIds: [],
    envelopes: [0, gap].map((time, sequence) => ({
      sequence, simulator,
      observedAt: { domain: "session" as const, milliseconds: time * 1000 },
      values: [
        { semanticId: "motion.position-x", value: time * 20 },
        { semanticId: "motion.position-z", value: 0 },
        { semanticId: "motion.yaw", value: 0 },
        { semanticId: "motion.speed", value: 20 + time * 10 },
      ],
    })),
  });
  for (const gap of [7 / 60, 0.15, 0.25]) {
    const lap = prepareSpectateLap(recording("iracing", gap));
    expect(sampleLap(lap, gap / 2, false)?.pose?.x).toBeCloseTo(gap * 10);
    expect(sampleLap(lap, gap / 2, false)?.values["motion.speed"]).toBeCloseTo(20 + gap * 5);
  }
  expect(sampleLap(prepareSpectateLap(recording("iracing", 0.3)), 0.15, false)).toBeNull();
  expect(sampleLap(prepareSpectateLap(recording("fm-2023", 0.15)), 0.075, false)).toBeNull();
});

test("AC EVO laps opening past the line replay on the game's lap clock from the line crossing", () => {
  // Brands Hatch GP capture: the first frame crossed the line but still reads the
  // previous lap's clock; the reset frame reports that lap as 92.421 s.
  const frames: Array<[clock: number, lastLap: number, x: number]> = [[92.446, 101.358, -133.22], [0.052, 92.421, -131.64], [0.307, 92.421, -116.67]];
  const replay: SemanticLapTelemetry = {
    lapId: 1, requestedSemanticIds: [],
    envelopes: frames.map(([clock, lastLap, x], index) => ({
      sequence: index, simulator: "ac-evo",
      observedAt: { domain: "wall-clock", milliseconds: 0 }, receivedAt: { domain: "wall-clock", milliseconds: 0 },
      values: [
        { semanticId: "timing.current-lap", value: clock },
        { semanticId: "timing.last-lap", value: lastLap },
        { semanticId: "motion.position-x", value: x },
        { semanticId: "motion.position-z", value: -392 },
        { semanticId: "motion.yaw", value: -0.4 },
      ],
    })),
  };
  const lap = prepareSpectateLap(replay);
  expect(lap.samples.map(sample => sample.time)).toEqual([0, 0.025, 0.052, 0.307].map(time => expect.closeTo(time, 6)));
  expect(lap.samples.slice(0, 2).map(sample => sample.values["motion.position-x"])).toEqual([-133.22, -133.22]);
  expect(lap.duration).toBeCloseTo(0.307, 6);
});

test.each([-1, 1])("AMS2 turn %i assigns physical slip to each wheel", direction => {
  const halfWheelbase = 1.3, halfFrontTrack = 0.8, halfRearTrack = 0.75;
  const speed = 10, steer = direction * 40, dt = 0.000001;
  const steeringAngle = 40 / (127 / 2) * 0.35;
  const radius = 2 * halfWheelbase / Math.tan(steeringAngle);
  // The rear axle follows the turning circle. Positive direction means right.
  // World yaw increases leftward, independently of the steering convention.
  const samples = [0, dt].map((time): SpectateSample => {
    const theta = speed * time / radius, yaw = -direction * theta;
    return { time, distance: speed * time, run: 0, values: {
      "motion.position-x": -direction * radius * (1 - Math.cos(theta)) + halfWheelbase * Math.sin(yaw),
      "motion.position-z": radius * Math.sin(theta) + halfWheelbase * Math.cos(yaw),
      "motion.yaw": yaw, "motion.speed": speed, "inputs.steer": steer,
    } };
  });
  const lap = { ...samples[0], samples, maximumGapSeconds: 0.1,
    replay: { envelopes: [{ simulator: "ams2" }] } } as unknown as SpectateLap;
  const angles = estimateWheelSlipAngles(lap, 0, { halfWheelbase, halfFrontTrack, halfRearTrack });
  // Each front wheel follows a circle with a different radius. The expected
  // tangent comes from the rear-axle circle and wheelbase, using physical FL/FR.
  const expected = [-halfFrontTrack, halfFrontTrack].map(rightOffset =>
    direction * (steeringAngle - Math.atan(2 * halfWheelbase / (radius - direction * rightOffset))));
  expected.push(0, 0);
  for (const [wheel, angle] of angles.entries()) {
    expect(angle).not.toBeNull();
    expect(Math.abs(angle! - expected[wheel]!)).toBeLessThan(0.00001);
  }
});

describe("channel values", () => {
  const channel = (extra: Partial<SpectateChannel>): SpectateChannel => ({ id: "x", label: "", unit: "", components: [], ...extra });
  const reading = (values: Record<string, unknown>, time = 0, distance = 0) => ({ time, distance, pose: null, values });

  test("a time delta needs a number on both sides of the car", () => {
    const delta = channel({ derived: "delta", delta: { distance: [0, 50, 100], values: [0.5, Number.NaN, 3] } });
    expect([-1, 0, 25, 50, 75, 100].map((distance) => channelValue(reading({}, 0, distance), delta, ""))).toEqual([null, 0.5, null, null, null, 3]);
  });

  test("a recorded value is read as one number, by position or by wheel name", () => {
    expect(channelValue(reading({ x: 5 }), channel({}), "")).toBe(5);
    expect(channelValue(reading({ x: Number.NaN }), channel({}), "")).toBeNull();
    expect(channelValue(reading({ x: [1, 2] }), channel({}), "1")).toBe(2);
    expect(channelValue(reading({ x: [1, 2] }), channel({}), "3")).toBeNull();
    expect(channelValue(reading({ x: { FL: 1, FR: 2 } }), channel({}), "1")).toBe(2);
    expect(channelValue(reading({ x: { yaw: 3 } }), channel({}), "yaw")).toBe(3);
    expect(channelValue(reading({}), channel({}), "0")).toBeNull();
    expect(channelValue(null, channel({}), "")).toBeNull();
  });

  test("g-force combines both accelerations and is missing when one of them is", () => {
    const gForce = channel({ derived: "g-force", metric: { source: "derived", confidence: "exact", binding: { kind: "derived", derivation: "g-force-v1", requires: ["motion.acceleration-x", "motion.acceleration-z"] } } });
    expect(channelValue(reading({ "motion.acceleration-x": 3 * 9.80665, "motion.acceleration-z": -4 * 9.80665 }), gForce, "")).toBeCloseTo(5);
    expect(channelValue(reading({ "motion.acceleration-x": 3 }), gForce, "")).toBeNull();
    expect(channelValue(reading({ "motion.acceleration-x": 3, "motion.acceleration-z": 4 }), channel({ derived: "g-force", metric: { source: "unavailable", reason: "source-limitation" } }), "")).toBeNull();
  });

  test("tire wear rate holds between two samples of a run, but not outside the lap or across runs", () => {
    const entry = (time: number, run: number, rate: number | null) => ({ time, run, rates: [rate, null, null, rate === null ? null : rate * 10] });
    const wear = channel({
      derived: "wear-rate",
      metric: { source: "derived", confidence: "high", binding: { kind: "derived", derivation: "wear-rate-v1", requires: ["tires.tire-wear"] } },
      wearRate: { a: [entry(1, 0, null), entry(2, 0, 0.1), entry(4, 0, 0.5), entry(5, 1, null), entry(6, 1, 0.2)], b: [entry(2, 0, 0.7)] },
    });
    const at = (time: number, component = "0", side: "a" | "b" = "a") => channelValue(reading({ "tires.tire-wear": [0, 0, 0, 0] }, time), wear, component, side);
    expect([0.5, 1, 2, 3, 4, 4.5, 5, 6, 7].map((time) => at(time))).toEqual([null, null, 0.1, 0.1, 0.5, null, null, 0.2, null]);
    expect([at(4, "3"), at(4, "1"), at(2, "0", "b"), at(3, "0", "b")]).toEqual([5, null, 0.7, null]);
  });
});

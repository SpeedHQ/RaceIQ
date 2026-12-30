import { expect, test } from "bun:test";
import { SpectateSceneRuntime, consumedWearRate, estimatedRaceLineSegments, hasOwnHeight, translateEstimatedRaceLineToScene, wheelHistoryDiscontinuity, wheelLabelsNeedRefresh } from "../../ui/SpectateSceneRuntime";
import { chassisAttitude, replaySpringThresholds, replaySpringTravel, resolveLapSuspension, sceneChassisAttitudeFit } from "../../ui/replay-suspension";
import { meanHeave, sceneSuspensionHeaveProfile } from "@raceiq/scene-3d/suspension";
import type { SpectateLap, SpectatePose, SpectateSample, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { Group, PerspectiveCamera, Scene, Vector3 } from "three";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { SpectateReading } from "@raceiq/lap-replay-contracts";
import { createSuspensionSpringResource, disposeSuspensionSpringResource } from "@raceiq/scene-3d/wireframe/SuspensionSpring";
import { createAnalysisWheels } from "@raceiq/scene-3d/wireframe/AnalysisWheels";
import { disposeWheelResource } from "@raceiq/scene-3d/wireframe/Wheel";
import { suspensionColor } from "@raceiq/scene-3d/wireframe-utils";
import { CONTACT_DROP_M } from "@raceiq/scene-3d/wireframe/TireTrails";

initGameAdapters();

test("replay springs reach 1 at the linked setup's bumpstops before game-normalized travel", () => {
  const samples = Array.from({ length: 50 }, (_, index) => ({ values: { "suspension.suspension-travel-m": [index / 1000, index / 1000, index / 1000, index / 1000] } }));
  const lap = (suspensionStops: unknown) => ({ samples, replay: { suspensionStops } }) as unknown as SpectateLap;
  const profile = sceneSuspensionHeaveProfile(samples, "ac-evo");
  const values = { "suspension.suspension-travel-m": [.011, .011, .011, .011], "suspension.norm-suspension-travel": [.2, .2, .2, .2] };
  expect(replaySpringTravel(values, lap({ bumpstopM: [.021, .021, .011, .011], source: "lap-setup" }), "ac-evo", profile)?.map(value => Number(value.toFixed(3))))
    .toEqual([.5, .5, 1, 1]);
  // No setup, or one whose stops leave no range on this lap, keeps the game's normalized travel.
  expect(replaySpringTravel(values, lap(null), "ac-evo", profile)).toEqual([.2, .2, .2, .2]);
  expect(replaySpringTravel(values, lap({ bumpstopM: [0, 0, 0, 0], source: "car-default" }), "ac-evo", profile)).toEqual([.2, .2, .2, .2]);
});

test("replay springs are green at the parked height on the bumpstop scale and on the game's own scale", () => {
  const samples = Array.from({ length: 50 }, (_, index) => ({ values: { "suspension.suspension-travel-m": Array(4).fill(-0.045 + index / 1000) } }));
  const profile = sceneSuspensionHeaveProfile(samples, "ac-evo");
  const suspensionIdle = { travelM: [-0.034, -0.039, -0.02, -0.016], norm: [0.16, 0.11, 0.3, 0.34] };
  const parked = { "suspension.suspension-travel-m": suspensionIdle.travelM, "suspension.norm-suspension-travel": suspensionIdle.norm };
  const colors = (lap: SpectateLap) => {
    const thresholds = replaySpringThresholds(lap, "ac-evo", profile);
    return replaySpringTravel(parked, lap, "ac-evo", profile)!.map((travel, wheel) => suspensionColor(travel, thresholds[wheel]!));
  };
  for (const suspensionStops of [null, { bumpstopM: [0, 0, 0.01, 0.01], source: "lap-setup" }]) {
    expect(colors({ samples, replay: { suspensionStops, suspensionIdle } } as unknown as SpectateLap)).toEqual(Array(4).fill("var(--severity-nominal)"));
  }
  const uncalibrated = { samples, replay: { suspensionStops: null, suspensionIdle: null } } as unknown as SpectateLap;
  expect(replaySpringThresholds(uncalibrated, "ac-evo", profile)).toEqual(Array(4).fill([25, 65, 85]));
});

/** ACC lap at 60 Hz for 60 s: slow road grade and banking plus fast chassis motion on the springs. */
function attitudeLap() {
  // ACC native signs: scene pitch = +pitch, scene roll = -roll.
  return Array.from({ length: 3600 }, (_, index) => {
    const time = index / 60;
    const frontRear = 0.01 * Math.sin(2 * Math.PI * 1.7 * time), leftRight = 0.015 * Math.sin(2 * Math.PI * 1.1 * time + 1);
    const grade = 0.1 * Math.sin(2 * Math.PI * time / 20), bank = 0.05 * Math.sin(2 * Math.PI * time / 15);
    return { time, values: {
      "suspension.suspension-travel-m": [0.03 + frontRear + leftRight, 0.03 + frontRear - leftRight, 0.03 - frontRear + leftRight, 0.03 - frontRear - leftRight],
      "motion.pitch": grade - 0.6 * frontRear,
      "motion.roll": -(bank + 1.2 * leftRight),
    } };
  }) as unknown as SpectateSample[];
}

test("replay body tilt follows the suspension, not road grade or banking", () => {
  const samples = attitudeLap();
  const profile = sceneSuspensionHeaveProfile(samples, "acc");
  // Gains are per axle/side difference ((FL + FR - RL - RR) / 2 = 2 × frontRear above).
  const fit = sceneChassisAttitudeFit(samples, "acc", profile)!;
  expect(fit.pitch).toBeCloseTo(-0.3, 2);
  expect(fit.roll).toBeCloseTo(0.6, 2);
  // On a hill with the front 20 mm and the left 30 mm more compressed, the body tilts by the springs only.
  const chassis = chassisAttitude([0.025, -0.005, 0.005, -0.025], fit, { pitch: 0, roll: 0 });
  expect(chassis.pitch).toBeCloseTo(-0.006, 3);
  expect(chassis.roll).toBeCloseTo(0.018, 3);
  expect(sceneChassisAttitudeFit(samples.map(sample => ({ ...sample, values: { "motion.pitch": 0, "motion.roll": 0 } })), "acc", null)).toBeNull();
});

test("lap suspension is recomputed when samples are appended, not served stale", () => {
  const head = attitudeLap().slice(0, 10);
  const grown = head.slice();
  const early = resolveLapSuspension(null, grown, "acc");
  // Too few readings for a fit yet.
  expect(early.fit).toBeNull();
  expect(resolveLapSuspension(early, grown, "acc")).toBe(early);
  grown.push(...attitudeLap().slice(10));
  const later = resolveLapSuspension(early, grown, "acc");
  expect(later).not.toBe(early);
  expect(later.fit).not.toBeNull();
  expect(later.profile).not.toBeNull();
  // Same samples under another game resolve against that game.
  expect(resolveLapSuspension(later, grown, "ams2")).not.toBe(later);
});

test("opponent laps own no recorded height except in AC EVO", () => {
  const own = { replay: {} } as SpectateLap, opponent = { replay: { opponentLapId: "x" } } as unknown as SpectateLap;
  expect(hasOwnHeight("acc", own)).toBe(true);
  expect(hasOwnHeight("acc", opponent)).toBe(false);
  expect(hasOwnHeight("ac-evo", opponent)).toBe(true);
});

test("replay suspension bounces each body in metres around its own lap median", () => {
  const a = new Group(), b = new Group();
  const sample = (raw: number[]) => ({ values: { "suspension.suspension-travel-m": raw } });
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    pair: { gameId: "ams2", a: { samples: [sample([.10, .10, .10, .10]), sample([.20, .20, .20, .20])], replay: {} },
      b: { samples: [sample([.30, .30, .30, .30]), sample([.50, .50, .50, .50])], replay: {} } },
    slots: [a, b].map(root => ({ body: { root }, wheels: [], springs: [], config: { gameId: "ams2", carModel: {} } })),
    groups: [new Group(), new Group()],
    tireInfo: false, heaveScratch: [[0, 0, 0, 0], [0, 0, 0, 0]], suspensions: [null, null],
  }) as SpectateSceneRuntime;
  const internals = runtime as unknown as {
    refreshSuspensions(): void;
    sideHeave(reading: SpectateReading, side: number): readonly number[] | null;
    updateWheels(side: number, reading: SpectateReading, heave: readonly number[] | null, elapsed: number, speed: number, playing: boolean, now: number, generation: number): void;
  };
  internals.refreshSuspensions();
  const update = (side: number, values: Record<string, unknown>) => {
    const reading = { values, time: 0, distance: 0, pose: null };
    internals.updateWheels(side, reading, internals.sideHeave(reading, side), 0, 1, false, 0, 0);
  };
  // AMS2 travel is extension-positive; the lap median is -0.15 m of compression.
  update(0, sample([.10, .10, .10, .10]).values);
  expect(a.position.y).toBeCloseTo(-.05);
  update(0, sample([.20, .20, .20, .20]).values);
  expect(a.position.y).toBeCloseTo(.05);
  update(1, sample([.40, .40, .40, .40]).values);
  expect(b.position.y).toBeCloseTo(0);
  // Bounce follows travel in metres; game-normalized travel only colors the springs.
  update(0, { ...sample([.20, .20, .20, .20]).values, "suspension.norm-suspension-travel": [.1, .3, .5, .7] });
  expect(a.position.y).toBeCloseTo(.05);
  // updateWheels only bounces the body; pose() owns its tilt.
  expect(a.rotation.x).toBe(0);
  expect(a.rotation.z).toBe(0);
  update(0, sample([.1, NaN, .1, .1]).values);
  expect(a.position.y).toBeCloseTo(0);
});

test("replay springs follow world-space wheel anchors and animate with chassis travel", () => {
  const scene = new Scene(), group = new Group(), body = new Group();
  group.position.set(10, 2, 20);
  group.rotation.y = Math.PI / 2;
  scene.add(group);
  const camera = new PerspectiveCamera(50, 1, .1, 100);
  camera.position.set(14, 6, 24);
  camera.lookAt(10, 2, 20);
  const springs = Array.from({ length: 4 }, () => createSuspensionSpringResource(scene));
  const raw = (value: number) => ({ "suspension.suspension-travel-m": [value, value, value, value] });
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    pair: { gameId: "ams2", a: { samples: [{ values: raw(.1) }, { values: raw(.2) }], replay: {} }, b: null },
    slots: [{ body: { root: body }, wheels: [], springs, config: {
      gameId: "ams2", carModel: { halfWheelbase: 1, halfFrontTrack: .75, halfRearTrack: .75 },
    } }],
    groups: [group], camera, canvas: { clientHeight: 800 },
    springBodyScratch: new Vector3(), springWheelScratch: new Vector3(), tireInfo: false,
    heaveScratch: [[0, 0, 0, 0], [0, 0, 0, 0]], suspensions: [null, null],
  }) as SpectateSceneRuntime;
  const internals = runtime as unknown as {
    refreshSuspensions(): void;
    sideHeave(reading: SpectateReading, side: number): readonly number[] | null;
    updateWheels(side: number, reading: SpectateReading, heave: readonly number[] | null, elapsed: number, speed: number, playing: boolean, now: number, generation: number): void;
  };
  internals.refreshSuspensions();
  const update = (values: Record<string, unknown>) => {
    const reading = { values, time: 0, distance: 0, pose: { x: 10, y: 2, z: 20, yaw: 0 } };
    internals.updateWheels(0, reading, internals.sideHeave(reading, 0), 0, 1, false, 0, 0);
  };
  try {
    update(raw(.2));
    expect(springs.every(spring => spring.spring.group.visible && spring.rod.group.visible)).toBe(true);
    const rod = springs[0]!.rod.workRuns[0]!;
    expect(rod[0]!.x).toBeCloseTo(9.6);
    expect(rod[0]!.z).toBeCloseTo(19);
    expect(rod[0]!.y).toBeCloseTo(2.33);
    expect(rod[1]!.y).toBeCloseTo(1.95);
    expect(body.position.y).toBeCloseTo(.05);
    update(raw(.1));
    expect(springs[0]!.rod.workRuns[0]![0]!.y).toBeCloseTo(2.23);
    expect(body.position.y).toBeCloseTo(-.05);
    update({});
    expect(springs.every(spring => !spring.spring.group.visible && !spring.rod.group.visible)).toBe(true);
    expect(body.position.y).toBeCloseTo(0);
    group.visible = false;
    update(raw(.1));
    expect(springs.every(spring => !spring.spring.group.visible && !spring.rod.group.visible)).toBe(true);
  } finally {
    for (const spring of springs) disposeSuspensionSpringResource(spring);
  }
});

test("replay wheels hold the road while the body keeps its recorded height", () => {
  const travel = (value: number) => [value, value, value, value];
  const sample = (value: number) => ({ values: { "suspension.suspension-travel-m": travel(value), "motion.position-y": 10 } });
  const lap = (opponent: boolean) => ({ samples: [sample(.02), sample(.04)], replay: opponent ? { opponentLapId: "x", envelopes: [] } : { envelopes: [] } });
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    pair: { gameId: "lmu", a: lap(false), b: lap(true) },
    motionElevations: [null, null], heaveScratch: [[0, 0, 0, 0], [0, 0, 0, 0]], suspensions: [null, null],
  }) as SpectateSceneRuntime;
  const internals = runtime as unknown as {
    refreshSuspensions(): void;
    sideHeave(reading: SpectateReading | null, side: 0 | 1): readonly number[] | null;
    carGroupElevation(reading: SpectateReading | null, side: 0 | 1, poseY: number | undefined, heave: readonly number[] | null): number | undefined;
  };
  internals.refreshSuspensions();
  const reading = (value: number, values: Record<string, unknown> = {}): SpectateReading => ({
    time: 0, distance: 0, pose: { x: 0, y: 10, z: 0, yaw: 0 },
    values: { "suspension.suspension-travel-m": travel(value), "motion.position-y": 10, ...values },
  });
  const elevation = (r: SpectateReading | null, side: 0 | 1) => internals.carGroupElevation(r, side, r?.pose ? 10 : undefined, internals.sideHeave(r, side));
  // 1 cm more compressed than the lap median: the chassis sank, so the wheels sit 1 cm higher.
  expect(elevation(reading(.04), 0)).toBeCloseTo(10.01);
  expect(elevation(reading(.02), 0)).toBeCloseTo(9.99);
  // Without the lap's own recorded height there is no chassis sink to undo.
  expect(elevation(reading(.04, { "motion.position-y": undefined }), 0)).toBe(10);
  expect(elevation(reading(.04), 1)).toBe(10);
  expect(elevation(reading(.04, { "suspension.suspension-travel-m": undefined }), 0)).toBe(10);
  expect(elevation(null, 0)).toBeUndefined();
  expect(meanHeave([.01, .01, .01, .01])).toBeCloseTo(.01);
});


test("estimated race-line connectors respect the recorded AMS2 cadence", () => {
  const samples = [0, 0.108, 0.216, 0.65].map((time, index) => ({
    time, run: index < 3 ? 0 : 1, distance: index,
    values: { "motion.position-x": index, "motion.position-z": 0 },
  } as SpectateSample));
  expect(estimatedRaceLineSegments(samples, false, 0.162)).toEqual([2, 0, 0, 3, 0, 0]);
  expect(estimatedRaceLineSegments(samples)).toHaveLength(18);
});

test("estimated race-line connectors bridge true gaps up to one second and reject invalid samples", () => {
  const sample = (time: number, x: unknown, z: unknown, run = 0): SpectateSample => ({
    time, run, distance: null, values: { "motion.position-x": x, "motion.position-z": z },
  } as SpectateSample);
  const samples = [
    sample(0, 0, 0),
    sample(1, 1, 1),
    sample(2.0001, 2, 2),
    sample(3, Number.NaN, 3),
    sample(4, 4, Number.POSITIVE_INFINITY),
    sample(4.5, 5, 5),
    sample(4.4, 6, 6),
    sample(5, undefined, 5),
    sample(5.5, undefined, 6),
    sample(6, 6, 6),
  ];
  expect(estimatedRaceLineSegments(samples)).toEqual([0, 0, 0, 1, 0, 1]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(0.1, 1, 1)])).toEqual([]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(0.101, 1, 1)])).toEqual([]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(0.1011, 1, 1)])).toEqual([0, 0, 0, 1, 0, 1]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(1, 1, 1)])).toEqual([0, 0, 0, 1, 0, 1]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(1.0001, 1, 1)])).toEqual([]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(0.2, 1, 1)], true)).toEqual([0, 0, 0, 1, 0, 1]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(0.4, 1, 1, 1)], true)).toEqual([0, 0, 0, 1, 0, 1]);
  expect(estimatedRaceLineSegments([sample(0, 0, 0), sample(1.0001, 1, 1)], true)).toEqual([]);
});

test("estimated race-line coordinates remain unchanged while translated relative to scene origin", () => {
  const sample = (time: number, x: number, y: number, z: number): SpectateSample => ({
    time, run: 0, distance: null, values: { "motion.position-x": x, "motion.position-y": y, "motion.position-z": z },
  } as SpectateSample);
  const source = [sample(0, 120, 40, -30), sample(1, 125, 58, -24)];
  const estimated = estimatedRaceLineSegments(source);
  const origin = { x: 100, y: 7, z: -40 };
  translateEstimatedRaceLineToScene(estimated, origin);
  expect(estimated).toEqual([20, 33, 10, 25, 51, 16]);
  expect(source.map(({ values }) => [values["motion.position-x"], values["motion.position-y"], values["motion.position-z"]])).toEqual([[120, 40, -30], [125, 58, -24]]);
});
test("wheel history ignores publications but resets for true seek discontinuities", () => {
  expect(wheelHistoryDiscontinuity(2, 2.05, 4, 4)).toBe(false);
  expect(wheelHistoryDiscontinuity(2, 2.05, 4, 5)).toBe(true);
  expect(wheelHistoryDiscontinuity(2, 1.95, 4, 4)).toBe(true);
  expect(wheelHistoryDiscontinuity(2, 3.1, 4, 4)).toBe(true);
});

test("ordinary playback label updates stay capped at 100ms; pause and invalidation refresh immediately", () => {
  expect(wheelLabelsNeedRefresh(true, 99, 0, 4, 4)).toBe(false);
  expect(wheelLabelsNeedRefresh(true, 100, 0, 4, 4)).toBe(true);
  expect(wheelLabelsNeedRefresh(true, 25, 0, 5, 4)).toBe(true);
  expect(wheelLabelsNeedRefresh(false, 25, 0, 4, 4)).toBe(true);
});

test("wheel wear rate converges at the same replay time regardless of frame rate", () => {
  const converge = (hz: number) => {
    let rate = 0;
    for (let frame = 1; frame <= hz; frame++) rate = consumedWearRate((frame - 1) * 0.005 / hz, frame * 0.005 / hz, 1 / hz, rate);
    return rate;
  };
  expect(converge(2)).toBeCloseTo(converge(60), 10);
  expect(converge(2)).toBeCloseTo(0.005, 4);
  expect(consumedWearRate(0.2, 0.1, 0.1, 0.004)).toBe(0);
});

test("production wheel wear rate resets on replacement and null gaps", () => {
  const wheels = Object.assign(Array(4), { map: () => [] });
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    slots: [{ config: { carModel: {}, gameId: "ams2", temperatureSemanticId: "", temperatureThresholds: {} }, wheels,
      wheelInfo: { labels: [], previousWear: [null, null, null, null], wearRates: [0, 0, 0, 0],
        timestamp: null, readingTime: null, lastUpdate: Infinity, labelGeneration: 0, playing: true,
        configurationGeneration: 0, invalidationGeneration: 0, seekGeneration: 0 } }, { wheels: [] }],
    pair: { gameId: "ams2", a: null, b: null },
    tireInfo: true, tireInfoOptions: {}, tireInfoGeneration: 0,
    camera: {}, groups: [new Group(), new Group()],
  }) as unknown as { updateWheels(side: 0 | 1, reading: SpectateReading | null, heave: readonly number[] | null, elapsed: number, speed: number, playing: boolean, now: number, seekGeneration: number): void; slots: { wheelInfo?: { wearRates: number[]; previousWear: (number | null)[] } }[] };
  const reading = (time: number, wear: number[] | null) => ({
    time, values: wear === null ? {} : { "tires.tire-wear": wear },
  } as SpectateReading);
  const update = runtime.updateWheels.bind(runtime);
  update(0, reading(1, [0.1, 0.1, 0.1, 0.1]), null, 0, 0, true, 1000, 0);
  update(0, reading(1.1, [0.101, 0.101, 0.101, 0.101]), null, 0, 0, true, 1100, 0);
  expect(runtime.slots[0]!.wheelInfo?.wearRates[0]).toBeGreaterThan(0);
  update(0, reading(1.2, [0, 0, 0, 0]), null, 0, 0, true, 1200, 0);
  expect(runtime.slots[0]!.wheelInfo?.wearRates[0]).toBe(0);
  update(0, reading(1.3, null), null, 0, 0, true, 1300, 0);
  expect(runtime.slots[0]!.wheelInfo?.wearRates[0]).toBe(0);
});


test("production wheel clock integrates capped playback at callback rates and resets discontinuities", () => {
  const run = (callbackHz: number) => {
    const groups = [new Group(), new Group()];
    const config = { gameId: "ams2" as const, carModel: { tireRadius: 0.34, halfWheelbase: 1, halfFrontTrack: 0.75, halfRearTrack: 0.75 } as Parameters<typeof createAnalysisWheels>[1], temperatureSemanticId: "", temperatureThresholds: {} };
    const wheels = groups.map(group => createAnalysisWheels(group, config.carModel));
    const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
      slots: wheels.map(wheels => ({ wheels, springs: [], config })),
      pair: { gameId: "ams2", a: null, b: null },
      lastWheelUpdate: 0,
    }) as SpectateSceneRuntime;
    const internals = runtime as unknown as {
      updateWheelAnimations(snapshot: SpectateSnapshot, heaveA: readonly number[] | null, heaveB: readonly number[] | null, now: number, nativeViewVisible: boolean): void;
      updateWheels(side: 0 | 1, reading: SpectateReading | null, heave: readonly number[] | null, elapsed: number, speed: number, playing: boolean, now: number, seekGeneration: number): void;
      lastWheelUpdate: number | null;
    };
    const reading: SpectateReading = { time: 0, distance: 0, pose: null, values: { "motion.speed": 10 } };
    const snapshot = (playing = true, seeking = false): SpectateSnapshot => ({
      time: 0, duration: 2, playing, speed: 1, positionLock: false, canLock: false,
      seeking, generation: 0, seekGeneration: 0, a: reading, b: reading,
    });
    const updateCalls: number[] = [];
    const update = internals.updateWheels.bind(runtime);
    internals.updateWheels = ((side, ...args) => {
      updateCalls.push(side);
      update(side, ...args);
    }) as typeof internals.updateWheels;
    try {
      const callbackStep = 1000 / callbackHz, capStep = 1000 / 30;
      let nextRender = capStep;
      for (let frame = 1; frame <= callbackHz * 2; frame++) {
        const callback = frame * callbackStep;
        while (callback + 1e-7 >= nextRender) {
          internals.updateWheelAnimations(snapshot(), null, null, nextRender, true);
          nextRender += capStep;
        }
      }
      const angle = wheels[0]![0]!.spin.rotation.z;
      for (const side of wheels) for (const wheel of side) expect(wheel.spin.rotation.z).toBeCloseTo(angle);
      expect(angle).toBeCloseTo(-(10 / 0.34) * 2, 4);
      expect(updateCalls.length).toBeGreaterThan(0);
      expect(updateCalls.length % 2).toBe(0);
      for (let index = 0; index < updateCalls.length; index += 2) {
        expect(updateCalls[index]).toBe(0);
        expect(updateCalls[index + 1]).toBe(1);
      }

      const beforeReset = angle;
      internals.updateWheelAnimations(snapshot(false), null, null, 2100, true);
      expect(internals.lastWheelUpdate).toBeNull();
      internals.updateWheelAnimations(snapshot(), null, null, 2200, true);
      expect(wheels[0]![0]!.spin.rotation.z).toBeCloseTo(beforeReset);
      internals.updateWheelAnimations(snapshot(), null, null, 2300, true);
      expect(wheels[0]![0]!.spin.rotation.z).toBeLessThan(beforeReset);
      internals.updateWheelAnimations(snapshot(true, true), null, null, 2400, true);
      expect(internals.lastWheelUpdate).toBeNull();
      internals.updateWheelAnimations(snapshot(), null, null, 2500, true);
      expect(internals.lastWheelUpdate).toBe(2500);
      internals.updateWheelAnimations(snapshot(), null, null, 2600, false);
      expect(internals.lastWheelUpdate).toBeNull();
      const beforeVisibleResume = wheels[0]![0]!.spin.rotation.z;
      internals.updateWheelAnimations(snapshot(), null, null, 2700, true);
      expect(wheels[0]![0]!.spin.rotation.z).toBeCloseTo(beforeVisibleResume);
      expect(internals.lastWheelUpdate).toBe(2700);
    } finally {
      for (const side of wheels) for (const wheel of side) disposeWheelResource(wheel);
    }
    return wheels[0]![0]!.spin.rotation.z;
  };
  expect(run(30)).toBeCloseTo(run(60));
  expect(run(60)).toBeCloseTo(run(120));
});
test("capped runtime frame skips interpolation before render deadline but interaction bypasses cap", () => {
  const originalDocument = globalThis.document;
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
  let interpolationCalls = 0, scheduled = 0;
  Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden: false } });
  globalThis.requestAnimationFrame = (() => ++scheduled) as typeof requestAnimationFrame;
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false, initialized: true, fpsCap: 30, lastRender: 100, interactionPending: false,
    resizePending: false, pendingFrames: [], dirty: true, settleFrames: 0,
    controller: {
      getSnapshot: () => ({ playing: true, seeking: false }),
      getFrameSnapshot: () => { interpolationCalls++; throw Error("stop after interpolation"); },
    },
  }) as SpectateSceneRuntime;
  const draw = runtime as unknown as { draw(now: number): void; interactionPending: boolean };
  try {
    draw.draw(110);
    expect(interpolationCalls).toBe(0);
    expect(scheduled).toBe(1);
    draw.interactionPending = true;
    expect(() => draw.draw(111)).toThrow("stop after interpolation");
  } finally {
    Object.defineProperty(globalThis, "document", { configurable: true, value: originalDocument });
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
  }
});

test("replay keeps wheels on the road and tilts only the body on its springs", () => {
  const group = new Group(), body = new Group();
  group.add(body);
  const samples = attitudeLap();
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    pair: { gameId: "acc", a: { samples, replay: {} }, b: null },
    canvas: { dataset: {} },
    origin: new Vector3(),
    slots: [{ body: { root: body }, groundLift: 0 }, { body: null, groundLift: 0 }],
    heaveScratch: [[0, 0, 0, 0], [0, 0, 0, 0]], suspensions: [null, null],
    attitudeScratch: [0, 1].map(() => ({ roadPitch: 0, roadRoll: 0, chassis: { pitch: 0, roll: 0 } })),
    motionElevations: [[0], null],
  }) as unknown as {
    motionElevations: [number[] | null, number[] | null];
    refreshSuspensions(): void;
    sideHeave(reading: SpectateReading, side: 0 | 1): readonly number[] | null;
    carAttitude(reading: SpectateReading | null, side: 0 | 1, heave: readonly number[] | null): unknown;
    pose(group: Group, pose: SpectatePose | null, side: 0 | 1, worldY: number | undefined, attitude: unknown): void;
  };
  runtime.refreshSuspensions();
  // Uphill (0.1 rad) with the front 20 mm and the left 30 mm more compressed than usual.
  const pose = { x: 0, y: 0, z: 0, yaw: 0.7, pitch: 0.1 - 0.006, roll: -(0.04 + 0.018) };
  const reading = { time: 0, distance: 0, pose, values: { "suspension.suspension-travel-m": [0.055, 0.025, 0.035, 0.005] } } as SpectateReading;
  const attitude = () => runtime.carAttitude(reading, 0, runtime.sideHeave(reading, 0));
  runtime.pose(group, pose, 0, undefined, attitude());
  expect(body.rotation.z).toBeCloseTo(-0.006, 3);
  expect(body.rotation.x).toBeCloseTo(0.018, 3);
  // With recorded elevation the wheels follow the drawn grade; schematic edges carry no banking.
  expect(group.rotation.z).toBeCloseTo(0.1, 3);
  expect(group.rotation.x).toBe(0);
  expect(group.rotation.y).toBeCloseTo(0.7 - Math.PI / 2);
  // Installed scenery draws the banking too; body and road add back up to the recording.
  Object.assign(runtime, { evoScene: { roadVisible: true } });
  runtime.pose(group, pose, 0, undefined, attitude());
  expect(group.rotation.x).toBeCloseTo(0.04, 3);
  // A flat scene has no hill or banking to sit on: the wheels stay level, the body still rides its springs.
  runtime.motionElevations = [null, null];
  runtime.pose(group, pose, 0, undefined, attitude());
  expect(group.rotation.z).toBe(0);
  expect(group.rotation.x).toBe(0);
  expect(body.rotation.z).toBeCloseTo(-0.006, 3);
  expect(body.rotation.x).toBeCloseTo(0.018, 3);
});

test("runtime initializes without pose then applies recovered pose", async () => {
  const errors: string[] = [];
  const groups = [new Group(), new Group()];
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false, initialized: false, initGeneration: 0, pendingFrames: [],
    renderer: { init: async () => {}, backend: {} },
    resources: { loadCarModelConfigs: async () => {} },
    pair: { gameId: "fm-2023", b: null },
    controller: { getSnapshot: () => ({ a: null }) },
    groups, slots: [{ body: null, groundLift: 0 }, { body: null, groundLift: 0 }],
    loadCar: async () => {},
    error: (message: string) => errors.push(message),
    fit: () => {}, startNextFrameRequest: () => {}, wake: () => {},
    canvas: { dataset: {} },
    origin: new Vector3(),
  }) as SpectateSceneRuntime;
  await (runtime as unknown as { initialize(): Promise<void> }).initialize();
  expect(runtime.initialized).toBe(true);
  expect(errors).toEqual([]);
  const internals = runtime as unknown as {
    pose(group: Group, pose: { x: number; y: number; z: number; yaw: number; pitch?: number; roll?: number } | null, side: 0 | 1, worldY: number | undefined, attitude: unknown): void;
  };
  const level = { roadPitch: 0, roadRoll: 0, chassis: { pitch: 0, roll: 0 } };
  internals.pose(groups[0]!, null, 0, undefined, level);
  expect(groups[0]!.visible).toBe(false);
  expect(groups[0]!.position.toArray()).toEqual([0, 0, 0]);
  internals.pose(groups[0]!, { x: 8, y: 2, z: -4, yaw: 1, pitch: 0.1, roll: 0.2 }, 0, undefined, level);
  expect(groups[0]!.position.toArray()).toEqual([8, 2, -4]);
  expect(groups[0]!.rotation.y).toBeCloseTo(1 - Math.PI / 2);
  // A catalogue car rises by its tyre radius so its wheels rest on a track drawn at recorded height.
  Reflect.get(runtime, "slots")[0].groundLift = 0.33;
  internals.pose(groups[0]!, { x: 8, y: 2, z: -4, yaw: 1 }, 0, undefined, level);
  expect(groups[0]!.position.y).toBeCloseTo(2.33);
  // AC EVO and LMU record the chassis; route edges at their own road height sit below it, so the car drops onto them.
  for (const gameId of ["ac-evo", "lmu"]) {
    Object.assign(runtime, { pair: { gameId, b: null }, nativeEdgeHeights: true });
    internals.pose(groups[0]!, { x: 8, y: 2, z: -4, yaw: 1 }, 0, undefined, level);
    expect(groups[0]!.position.y).toBeCloseTo(2.33 - CONTACT_DROP_M);
  }
});
test("frame requests queue before initialization and settle only after matching rendered time", async () => {
  const seeks: number[] = [];
  const snapshot = { a: { time: 0 } };
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false,
    initialized: false,
    pendingFrames: [],
    pair: { a: { replay: { envelopes: [{}, {}] } } },
    controller: {
      getSnapshot: () => snapshot,
      seekFrame: (_side: string, index: number) => { seeks.push(index); snapshot.a = { time: index }; },
    },
    wake: () => {},
  }) as SpectateSceneRuntime;
  const internals = runtime as unknown as {
    initialized: boolean;
    startNextFrameRequest(): void;
    settleRenderedFrame(snapshot: Pick<SpectateSnapshot, "a">): void;
  };
  const first = runtime.requestFrame(0);
  const second = runtime.requestFrame(1);
  expect(seeks).toEqual([]);
  internals.initialized = true;
  internals.startNextFrameRequest();
  expect(seeks).toEqual([0]);
  const settle = (frame: number) => internals.settleRenderedFrame({
    a: { time: frame, distance: null, pose: null, values: {} },
  });
  settle(1);
  let firstSettled = false;
  void first.then(() => { firstSettled = true; });
  await Promise.resolve();
  expect(firstSettled).toBe(false);
  settle(0);
  await first;
  expect(seeks).toEqual([0, 1]);
  settle(1);
  await second;
});

test("invalid frame indices reject instead of seeking another frame", async () => {
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false, initialized: false, pendingFrames: [], pair: { a: { replay: { envelopes: [{}] } } },
    controller: { getSnapshot: () => ({ a: null }), seekFrame: () => { throw new Error("unexpected seek"); } },
    wake: () => {},
  }) as SpectateSceneRuntime;
  await expect(runtime.requestFrame(-1)).rejects.toThrow("Replay frame unavailable");
  await expect(runtime.requestFrame(1)).rejects.toThrow("Replay frame unavailable");
});

test("rejecting pending frame queue settles every promise", async () => {
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false, initialized: false, pendingFrames: [], pair: { a: { replay: { envelopes: [{}, {}] } } },
    controller: { getSnapshot: () => ({ a: null }), seekFrame: () => {} }, wake: () => {},
  }) as SpectateSceneRuntime;
  const first = runtime.requestFrame(0);
  const second = runtime.requestFrame(1);
  const internals = runtime as unknown as { rejectPendingFrames(error: Error): void };
  internals.rejectPendingFrames(new Error("Scene runtime disposed"));
  await expect(first).rejects.toThrow("Scene runtime disposed");
  await expect(second).rejects.toThrow("Scene runtime disposed");
});

test("frame requests pause moving snapshots for exact render then restore playback", async () => {
  const snapshot = { a: { time: 0 }, playing: true };
  let playCalls = 0;
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false, initialized: true, pendingFrames: [], resumePlaybackAfterFrames: false,
    pair: { a: { replay: { envelopes: [{}] } } },
    controller: {
      getSnapshot: () => snapshot,
      pause: () => { snapshot.playing = false; },
      play: () => { snapshot.playing = true; playCalls++; },
      seekFrame: () => { snapshot.a = { time: 1 }; },
    },
    wake: () => {},
  }) as SpectateSceneRuntime;
  const requested = runtime.requestFrame(0);
  expect(snapshot.playing).toBe(false);
  const internals = runtime as unknown as { settleRenderedFrame(snapshot: Pick<SpectateSnapshot, "a">): void };
  internals.settleRenderedFrame({ a: { time: 1, distance: null, pose: null, values: {} } });
  await requested;
  expect(playCalls).toBe(1);
  expect(snapshot.playing).toBe(true);
});

test("initialization failure rejects cold queued frame requests", async () => {
  const runtime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false,
    initialized: false,
    initGeneration: 0,
    pendingFrames: [],
    resumePlaybackAfterFrames: false,
    pair: { a: { replay: { envelopes: [{}] } } },
    renderer: { init: () => Promise.reject(new Error("renderer unavailable")) },
    controller: { getSnapshot: () => ({ a: null }), seekFrame: () => {}, play: () => {} },
    wake: () => {},
    error: () => {},
  }) as SpectateSceneRuntime;
  const requested = runtime.requestFrame(0);
  const internals = runtime as unknown as { initialize(): Promise<void> };
  await internals.initialize();
  await expect(requested).rejects.toThrow("Scene initialization failed");
  await expect(runtime.requestFrame(0)).rejects.toThrow("Scene initialization failed");
});

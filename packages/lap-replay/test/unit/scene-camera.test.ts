import { afterEach, expect, test } from "bun:test";
import { circleLap, openScene } from "../support/scene-runtime";

let scene: Awaited<ReturnType<typeof openScene>>;
afterEach(() => scene.dispose());

async function zoomTo(blend: "0" | "1", onFrame = () => {}) {
  for (let step = 0; step < 150 && scene.dataset.zoomBlend !== blend; step++) {
    scene.wheel(blend === "0" ? -120 : 120);
    await scene.frame();
    onFrame();
  }
  expect(scene.dataset.zoomBlend).toBe(blend);
}
const TIRE_INFO: Parameters<typeof scene.runtime.setTireInfo>[1] = {
  fmtTemp: (value) => `${value.toFixed(0)}°C`,
  temperatureLabels: { inner: "Inner", middle: "Middle", outer: "Outer", core: "Core", carcass: "Carcass", surface: "Surface" },
  pitTemperatureLabel: "Pit temp", carcassLabel: "Carcass", pitHealthLabel: "Pit health", coldPressureLabel: "Cold pressure", pressureLabel: "Pressure",
  brakeLabel: "Brake", wearRateLabel: "Wear/s", snapshotStaleLabel: "Stale", pressureOptimal: [undefined, undefined],
};
const turn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

test("zooming moves smoothly between cars and badges and never shows both", async () => {
  scene = await openScene();
  await zoomTo("0");
  const frames: { blend: number; car: boolean; badge: boolean }[] = [];
  const record = () => frames.push({ blend: scene.number("zoomBlend"), car: scene.dataset.aCarVisible === "true", badge: scene.dataset.aMarkerVisible === "true" });
  record();
  expect(frames[0]).toEqual({ blend: 0, car: true, badge: false });
  await zoomTo("1", record);
  expect(frames.at(-1)).toEqual({ blend: 1, car: false, badge: true });
  expect(new Set(frames.filter(({ blend }) => blend > 0 && blend < 1).map(({ blend }) => blend)).size).toBeGreaterThan(2);
  expect(frames.filter(({ car, badge }) => car === badge)).toEqual([]);
  expect(scene.number("schematicLineWidth")).toBeGreaterThan(0);
  expect(scene.number("schematicLineWidth")).toBeLessThanOrEqual(1.5);
  expect(scene.dataset.schematicLaneOffset).toBe("3");
});

test("the camera stays where the wheel left it, near and far, and through a resize", async () => {
  scene = await openScene();
  for (const blend of ["1", "0"] as const) {
    await zoomTo(blend);
    const radius = scene.number("cameraRadius");
    await scene.settle();
    expect(scene.number("cameraRadius")).toBeCloseTo(radius, 5);
    expect(scene.dataset.zoomBlend).toBe(blend);
  }
  await zoomTo("1");
  const radius = scene.number("cameraRadius");
  scene.runtime.resize(800, 500, 1);
  await scene.settle();
  expect(scene.number("cameraRadius")).toBeCloseTo(radius, 5);
});

test("following car A's direction turns the camera with the car, near and far", async () => {
  scene = await openScene();
  for (const blend of ["0", "1"] as const) {
    await zoomTo(blend);
    scene.runtime.setDirectionLock(true);
    scene.controller.scrub(2);
    await scene.settle();
    const theta = scene.number("cameraTheta"), yaw = scene.number("aYaw");
    scene.controller.scrub(6);
    await scene.settle();
    const carTurn = turn(yaw, scene.number("aYaw"));
    expect(Math.abs(carTurn)).toBeGreaterThan(1);
    expect(turn(theta, scene.number("cameraTheta"))).toBeCloseTo(carTurn, 3);
    scene.runtime.setDirectionLock(false);
    const free = scene.number("cameraTheta");
    scene.controller.scrub(9);
    await scene.settle();
    expect(scene.number("cameraTheta")).toBeCloseTo(free, 3);
  }
});

test("the close camera keeps the midpoint of both cars in the middle of every playback frame", async () => {
  scene = await openScene({ gameId: "f1-2025", laps: [circleLap(20), circleLap(20.5)] });
  scene.controller.setPositionLock(false);
  scene.controller.scrub(4);
  await zoomTo("0");
  await scene.settle();
  scene.controller.play();
  let travelled = 0, x = scene.number("aX"), z = scene.number("aZ");
  for (let count = 0; count < 30; count++) {
    await scene.frame(1000 / 60);
    travelled += Math.hypot(scene.number("aX") - x, scene.number("aZ") - z);
    x = scene.number("aX");
    z = scene.number("aZ");
    expect(Math.hypot(scene.number("aScreenX") + scene.number("bScreenX"), scene.number("aScreenY") + scene.number("bScreenY")) / 2).toBeLessThan(0.05);
  }
  expect(travelled).toBeGreaterThan(20);
});

test("a mouse drag orbits, and a pinch zooms further than the wheel at the same step", async () => {
  scene = await openScene();
  const pointer = (type: "pointerdown" | "pointermove" | "pointerup", pointerId: number, clientX: number, clientY: number, pointerType = "mouse") => scene.orbit.dispatch({
    type, pointerId, pointerType, button: type === "pointermove" ? -1 : 0, clientX, clientY, pageX: clientX, pageY: clientY, ctrlKey: false, metaKey: false, shiftKey: false,
  });
  const theta = scene.number("cameraTheta");
  pointer("pointerdown", 1, 400, 300);
  pointer("pointermove", 1, 448, -8);
  await scene.frame();
  expect(Math.abs(scene.number("cameraTheta") - theta)).toBeGreaterThan(0.05);
  pointer("pointerup", 1, 448, -8);
  expect(scene.captures).toEqual([{ pointerId: 1, capture: true }, { pointerId: 1, capture: false }]);

  const zoomed = async (act: () => void) => {
    const before = scene.number("cameraRadius");
    act();
    await scene.frame();
    return scene.number("cameraRadius") / before;
  };
  const plain = await zoomed(() => scene.wheel(-10));
  scene.orbit.dispatch({ type: "keydown", key: "Control" });
  const held = await zoomed(() => scene.wheel(-10, true));
  scene.orbit.dispatch({ type: "keyup", key: "Control" });
  const pinch = await zoomed(() => scene.wheel(-10, true));
  expect(plain).toBeLessThan(1);
  expect(held).toBeCloseTo(plain, 5);
  expect(pinch).toBeLessThan(plain * 0.99);

  expect(await zoomed(() => {
    pointer("pointerdown", 2, 380, 300, "touch");
    pointer("pointerdown", 3, 420, 300, "touch");
    pointer("pointermove", 2, 360, 300, "touch");
    pointer("pointermove", 3, 440, 300, "touch");
  })).toBeLessThan(0.99);
});

test("tire trails follow both cars: a short piece, then the whole lap, then none", async () => {
  scene = await openScene();
  scene.controller.scrub(5);
  await zoomTo("0");
  const counts = async (mode: "off" | "short" | "full") => {
    scene.runtime.setTireTrailMode(mode);
    await scene.settle();
    return ["aTrailCount", "bTrailCount", "aFullTrailCount", "bFullTrailCount"].map((name) => scene.number(name));
  };
  expect(await counts("off")).toEqual([0, 0, 0, 0]);
  const [shortA, shortB, ...noFull] = await counts("short");
  expect(shortA).toBeGreaterThan(0);
  expect(shortB).toBeGreaterThan(0);
  expect(noFull).toEqual([0, 0]);
  const [stillShortA, stillShortB, fullA, fullB] = await counts("full");
  expect([stillShortA, stillShortB]).toEqual([0, 0]);
  expect(fullA).toBeGreaterThan(256);
  expect(fullB).toBeGreaterThan(256);
  expect(await counts("off")).toEqual([0, 0, 0, 0]);
});

test("cars stand at their recorded position and heading, on colored pedal lines that input walls split apart", async () => {
  const braking = circleLap(20);
  for (const sample of braking.samples) if (sample.time > 8 && sample.time < 10) Object.assign(sample.values, { "inputs.accel": 0, "inputs.brake": 1 });
  scene = await openScene({ laps: [braking, braking] });
  scene.controller.scrub(3);
  await scene.settle();
  const recorded = braking.samples[60]!.values;
  for (const side of ["a", "b"]) {
    expect(scene.number(`${side}X`)).toBeCloseTo(recorded["motion.position-x"] as number, 2);
    expect(scene.number(`${side}Z`)).toBeCloseTo(recorded["motion.position-z"] as number, 2);
    expect(scene.number(`${side}Yaw`)).toBeCloseTo(recorded["motion.yaw"] as number, 2);
    for (const line of ["RacingLine", "Brake", "Throttle"]) expect(scene.number(`${side}${line}Segments`)).toBeGreaterThan(0);
  }
  scene.runtime.setInputWall(false);
  await scene.settle();
  expect([scene.dataset.aPedalLineRuns, scene.dataset.bPedalLineRuns]).toEqual(["0", "0"]);
  scene.runtime.setInputWall(true);
  await scene.settle();
  expect(scene.number("aPedalLineRuns")).toBeGreaterThan(0);
  expect(scene.number("bPedalLineRuns")).toBeGreaterThan(0);
});

test("a paused scene stops drawing until something changes", async () => {
  scene = await openScene();
  await scene.settle();
  const drawn = scene.draws();
  await scene.settle();
  expect(scene.draws()).toBe(drawn);
  scene.controller.scrub(4);
  await scene.frame();
  expect(scene.draws()).toBeGreaterThan(drawn);
});

test("a hidden car body leaves the chassis and the tire readings of both cars in view", async () => {
  const lap = () => circleLap(20, { values: { "tire.temperature.surface.representative": [80, 82, 84, 86] } });
  scene = await openScene({ laps: [lap(), lap()] });
  for (let step = 0; step < 32 && scene.dataset.nativeViewVisible !== "true"; step++) {
    scene.wheel(-360);
    await scene.frame();
  }
  await scene.settle();
  expect(scene.dataset).toMatchObject({ aCarVisible: "true", bCarVisible: "true", aTireInfoVisibleCount: "0", bTireInfoVisibleCount: "0" });
  scene.runtime.setCarModelMode("hidden");
  scene.runtime.setTireInfo(true, TIRE_INFO);
  await scene.settle();
  expect(scene.dataset).toMatchObject({
    aCarVisible: "false", aChassisVisible: "true", aTireInfoVisibleCount: "4",
    bCarVisible: "false", bChassisVisible: "true", bTireInfoVisibleCount: "4",
  });
});

test("a lap on its own leaves every reading of car B empty", async () => {
  scene = await openScene({ laps: [circleLap(20), null] });
  scene.controller.scrub(3);
  await scene.settle();
  expect(scene.dataset).toMatchObject({
    sideAState: "ready", bX: "", bZ: "", bYaw: "", bScreenX: "", bCarVisible: "false", bMarkerVisible: "false",
    bWheelVisibleCount: "0", bSuspensionVisibleCount: "0", bTireInfoVisibleCount: "0",
  });
  expect(scene.dataset.sideBState).toBeUndefined();
  expect(scene.number("aX")).toBeGreaterThan(1000);
});

test("springs appear up close, and only on the car that recorded its suspension", async () => {
  scene = await openScene({ laps: [circleLap(20, { values: { "suspension.norm-suspension-travel": [0.2, 0.4, 0.6, 0.8] } }), circleLap(20)] });
  await scene.settle();
  await zoomTo("0");
  await scene.settle();
  expect(scene.dataset).toMatchObject({ aCarVisible: "true", bCarVisible: "true", aSuspensionVisibleCount: "4", bSuspensionVisibleCount: "0" });
  await zoomTo("1");
  await scene.settle();
  expect(scene.dataset).toMatchObject({ aCarVisible: "false", aSuspensionVisibleCount: "0" });
});

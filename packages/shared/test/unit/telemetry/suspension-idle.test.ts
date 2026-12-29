import { expect, test } from "bun:test";
import { suspensionIdleFromPackets, SuspensionIdleTracker, type SuspensionIdlePacket } from "../../../telemetry/suspension-idle";

const norm = (travelM: number) => Math.max(0, Math.min(1, 0.5 + travelM / 0.1));

function packet(travelM: readonly [number, number, number, number], Speed = 0): SuspensionIdlePacket {
  const [fl, fr, rl, rr] = travelM;
  return {
    Speed,
    SuspensionTravelMFL: fl, SuspensionTravelMFR: fr, SuspensionTravelMRL: rl, SuspensionTravelMRR: rr,
    NormSuspensionTravelFL: norm(fl), NormSuspensionTravelFR: norm(fr), NormSuspensionTravelRL: norm(rl), NormSuspensionTravelRR: norm(rr),
  };
}
const parked = (count: number, travelM: readonly [number, number, number, number] = [-0.034, -0.038, -0.019, -0.015]) =>
  Array.from({ length: count }, () => packet(travelM));

test("parked height is the median per corner, on both travel scales", () => {
  const packets = parked(60);
  packets[10] = packet([-0.033, -0.038, -0.019, -0.015]);
  const idle = suspensionIdleFromPackets([packet([0.01, 0.02, 0.03, 0.04], 50), ...packets]);
  expect(idle?.travelM).toEqual([-0.034, -0.038, -0.019, -0.015]);
  [0.16, 0.12, 0.31, 0.35].forEach((value, corner) => expect(idle!.norm[corner]).toBeCloseTo(value, 6));
});

test("a lap without a long enough stop has no parked height", () => {
  expect(suspensionIdleFromPackets([])).toBeNull();
  expect(suspensionIdleFromPackets(parked(59))).toBeNull();
  expect(suspensionIdleFromPackets([...parked(40), packet([0, 0.01, 0, 0], 5), ...parked(40)])).toBeNull();
  expect(suspensionIdleFromPackets(parked(200).map((entry) => ({ ...entry, Speed: 0.5 })))).toBeNull();
});

test("readings that are missing, invalid or all zero are not a parked car", () => {
  expect(suspensionIdleFromPackets(parked(200, [0, 0, 0, 0]))).toBeNull();
  expect(suspensionIdleFromPackets(parked(200, [Number.NaN, 0.01, 0.01, 0.01]))).toBeNull();
  expect(suspensionIdleFromPackets(Array.from({ length: 200 }, () => ({ Speed: 0 })))).toBeNull();
});

test("a body still rocking after braking is skipped until it settles", () => {
  const rocking = Array.from({ length: 90 }, (_, index) => packet([-0.02 + 0.006 * Math.sin(index / 4), -0.02, -0.02, -0.02]));
  const idle = suspensionIdleFromPackets([...rocking, ...parked(80, [-0.011, -0.012, 0.002, 0.003])]);
  expect(idle?.travelM).toEqual([-0.011, -0.012, 0.002, 0.003]);
});

test("a short stop held on the brakes gives way to where the car is parked for longer", () => {
  const tracker = new SuspensionIdleTracker();
  const onBrakes = parked(120, [-0.019, -0.005, 0.007, 0]).map((entry) => tracker.observe(entry)).filter((idle) => idle !== null);
  expect(onBrakes.map(({ travelM }) => travelM)).toEqual([[-0.019, -0.005, 0.007, 0]]);
  tracker.observe(packet([0, 0, 0, 0.01], 40));
  const inPits = parked(600, [-0.011, -0.013, 0.002, 0.003]).map((entry) => tracker.observe(entry)).filter((idle) => idle !== null);
  expect(inPits.at(-1)?.travelM).toEqual([-0.011, -0.013, 0.002, 0.003]);
  expect(tracker.idle).toBe(inPits.at(-1)!);
});

test("a stop in the pit box replaces longer stops out on track, whichever comes first", () => {
  const onTrack = parked(600, [-0.019, -0.005, 0.007, 0]).map((entry) => ({ ...entry, acc: { pitStatus: "out" } }));
  const inPitBox = parked(60, [-0.011, -0.013, 0.002, 0.003]).map((entry) => ({ ...entry, acc: { pitStatus: "in_pit" } }));
  expect(suspensionIdleFromPackets(onTrack)?.travelM).toEqual([-0.019, -0.005, 0.007, 0]);
  expect(suspensionIdleFromPackets([...onTrack, ...inPitBox])?.travelM).toEqual([-0.011, -0.013, 0.002, 0.003]);
  expect(suspensionIdleFromPackets([...inPitBox, ...onTrack])?.travelM).toEqual([-0.011, -0.013, 0.002, 0.003]);
});

test("a parked height that barely moves is not reported again", () => {
  const tracker = new SuspensionIdleTracker();
  const reports = [...parked(60), ...parked(600, [-0.0335, -0.038, -0.019, -0.015])].filter((entry) => tracker.observe(entry) !== null);
  expect(reports).toHaveLength(1);
});

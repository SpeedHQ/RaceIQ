import { expect, test } from "bun:test";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { buildMapView, isMapModeRecorded, LAP_A_WORDS, type MapMode, type MapUnits } from "../../ui/time-loss/map-modes";

const METERS = 401;
const channel = (value: (meter: number) => number) => Float32Array.from({ length: METERS }, (_, meter) => value(meter));
const wheels = (value: (meter: number) => number) => ({ FL: channel(value), FR: channel(value), RL: channel(value), RR: channel(value) });
const flat = (value: number) => channel(() => value);
const UNITS: MapUnits = { speed: (mps) => mps * 3.6, speedLabel: "km/h", fuel: "litre" };

function lap(channels: Partial<AlignedLapTrace>): AlignedLapTrace {
  return { speedMps: flat(40), throttle: flat(1), brake: flat(0), fuel: flat(20), positionX: flat(1), positionZ: flat(1), tireWear: null, balanceDeg: null, latG: null, longG: null, ...channels } as AlignedLapTrace;
}
function corner(index: number, extra: Partial<CornerLoss> = {}): CornerLoss {
  const inputs = { minSpeedMps: 30, gear: 3, brakeBeforeApexM: null };
  return { index, label: `T${index + 1}`, startIdx: index * 100, endIdx: index * 100 + 99, apexIdx: index * 100 + 90, refApexIdx: index * 100 + 90, lossS: 0, lap: inputs, ref: inputs, ...extra };
}
function draw(mode: MapMode, a: Partial<AlignedLapTrace>, b: Partial<AlignedLapTrace>, { corners = [corner(0)], offsetM = flat(0), units = UNITS }: { corners?: CornerLoss[]; offsetM?: Float32Array; units?: MapUnits } = {}) {
  const view = buildMapView(mode, { a: lap(a), b: lap(b), stepMeters: 1, loss: { corners, offsetM } }, units, LAP_A_WORDS)!;
  return {
    /** What the legend says about the color the map has at a meter. */
    at: (meter: number) => view.legend.find(({ color }) => color === view.overlay!.colors[meter])?.text,
    labels: [...view.overlay!.labels].map(([index, { text }]) => [index, text]),
  };
}

test("speed is judged beyond 2 km/h, and corners are labelled with their slowest speed", () => {
  const speeds = channel((meter) => (meter < 100 ? 41 : meter < 200 ? 40.5 : 39));
  const { at, labels } = draw("speed", { speedMps: speeds }, {}, { corners: [corner(0, { lap: { minSpeedMps: 32, gear: 3, brakeBeforeApexM: null } }), corner(1)] });
  expect([at(50), at(150), at(250)]).toEqual(["A faster", "Within 2 km/h", "A slower"]);
  expect(labels).toEqual([[0, "+7"]]);
});

test("only the three corners with the largest difference are labelled", () => {
  const slower = (index: number, by: number) => corner(index, { lap: { minSpeedMps: 30 - by, gear: 3, brakeBeforeApexM: null } });
  const { labels } = draw("speed", { speedMps: flat(39) }, {}, { corners: [slower(0, 2), slower(1, 1), slower(2, 4), slower(3, 3)] });
  expect(new Map(labels as [number, string][])).toEqual(new Map([[2, "−14"], [3, "−11"], [0, "−7"]]));
});

test("a longer brake application counts, a one-meter stab does not", () => {
  const { at } = draw("brake", { brake: channel((meter) => (meter >= 100 && meter < 130) || meter === 200 ? 1 : 0) }, { brake: channel((meter) => (meter >= 300 && meter < 330 ? 1 : 0)) });
  expect([at(115), at(200), at(315)]).toEqual(["A brakes more", "Within 10%", "A brakes less"]);
});

test("a corner says how much later lap A brakes, unless the laps do not brake for it within 80 m of each other", () => {
  const braking = (index: number, a: number | null, b: number) => corner(index, { lap: { minSpeedMps: 30, gear: 3, brakeBeforeApexM: a }, ref: { minSpeedMps: 30, gear: 3, brakeBeforeApexM: b } });
  const { labels } = draw("brake", { brake: flat(0.5) }, { brake: flat(0.5) }, { corners: [braking(0, 20, 50), braking(1, 45, 20), braking(2, 5, 86), braking(3, null, 40)] });
  expect(labels).toEqual([[0, "+30 m"], [1, "−25 m"]]);
});

test("throttle is averaged and labelled per corner", () => {
  const { at, labels } = draw("throttle", { throttle: channel((meter) => (meter < 200 ? 0.5 : 1)) }, { throttle: channel((meter) => (meter < 200 ? 1 : 0.95)) });
  expect([at(100), at(300)]).toEqual(["A has less", "Within 10%"]);
  expect(labels).toEqual([[0, "−50%"]]);
});

test("grip is measured against each lap's own peak", () => {
  const { at } = draw("grip", { latG: channel((meter) => (meter < 200 ? 1 : 0.5)), longG: flat(0.001) }, { latG: channel((meter) => (meter < 300 ? 2 : 1)), longG: flat(0.001) });
  expect([at(100), at(250), at(350)]).toEqual(["Within 8%", "A uses less", "Within 8%"]);
});

test("balance names the car's behavior on each side", () => {
  const { at, labels } = draw("balance", { balanceDeg: channel((meter) => (meter < 100 ? 3 : meter < 200 ? 1.5 : -2)) }, { balanceDeg: flat(1) });
  expect([at(50), at(150), at(250)]).toEqual(["A understeers more", "Within 1°", "A oversteers more"]);
  expect(labels).toEqual([[0, "+2.0°"]]);
});

test("fuel is judged over 150 m, in liters and in shares of a tank", () => {
  const using = (start: number, perMeter: number) => ({ fuel: channel((meter) => start - meter * perMeter) });
  expect(draw("fuel", using(20, 0.0011), using(30, 0.001)).at(200)).toBe("A used more");
  expect(draw("fuel", using(20, 0.001), using(20, 0.0011)).at(200)).toBe("A used less");
  expect(draw("fuel", using(20, 0.001), using(20, 0.001005)).at(200)).not.toMatch(/^A used/);
  const units: MapUnits = { ...UNITS, fuel: "fraction" };
  expect(draw("fuel", using(0.5, 1.005e-5), using(0.5, 1e-5), { units }).at(200)).not.toMatch(/^A used/);
  expect(draw("fuel", using(0.5, 1.4e-5), using(0.5, 1e-5), { units }).at(200)).toBe("A used more");
});

test("tires already worn at the start of the lap do not count as wear of this lap", () => {
  const worn = draw("wear", { tireWear: wheels((meter) => 0.3 + meter * 1e-5) }, { tireWear: wheels((meter) => meter * 1e-5) });
  expect(worn.at(400)).not.toMatch(/^A wore/);
  const more = draw("wear", { tireWear: wheels((meter) => meter * 2e-5) }, { tireWear: wheels((meter) => meter * 1e-5) });
  expect(more.at(50)).not.toMatch(/^A wore/);
  expect(more.at(400)).toBe("A wore more");
});

test("the line has distances and no better side", () => {
  const { at, labels } = draw("line", {}, {}, { offsetM: channel((meter) => (meter < 40 ? 0.3 : meter < 80 ? -1 : 2)) });
  expect([at(20), at(60), at(150)]).toEqual(["Under 0.5 m apart", "0.5 to 1.5 m", "Over 1.5 m"]);
  expect(labels).toEqual([[0, "2.0 m"]]);
});

test("a channel that is missing or always zero in either lap cannot be shown", () => {
  const braked = lap({ brake: flat(0.4), balanceDeg: flat(1) });
  expect(isMapModeRecorded("brake", braked, braked)).toBe(true);
  expect(isMapModeRecorded("brake", braked, lap({}))).toBe(false);
  expect(isMapModeRecorded("balance", lap({}), braked)).toBe(false);
  expect(isMapModeRecorded("time", lap({}), lap({}))).toBe(true);
  expect(buildMapView("balance", { a: braked, b: lap({}), stepMeters: 1, loss: { corners: [], offsetM: flat(0) } }, UNITS, LAP_A_WORDS)).toBeNull();
});

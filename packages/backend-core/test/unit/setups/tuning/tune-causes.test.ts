import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { describe, expect, test } from "bun:test";
import { TREE_KINDS } from "@raceiq/backend-core/ai/tune-cause-catalog";
import type { StintLap } from "@raceiq/backend-core/ai/tune-cause-evidence";
import { buildCauseTrees } from "@raceiq/backend-core/ai/tune-causes";
import { telemetryToSymptoms } from "@raceiq/backend-core/ai/tune-symptoms";
import type { Corner } from "@raceiq/backend-core/lap-analysis/corners";
import type { GameId } from "@raceiq/shared/games/ids";
import type { CauseId, SymptomCauseTree, SymptomTreeKind } from "@raceiq/shared/racing/tuning/causes";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

initGameAdapters();

type Channels = Partial<TelemetryPacket>;
interface CornerDrive { kph?: number; entry?: Channels; mid?: Channels; exit?: Channels }
interface Drive { gameId?: GameId; base?: (lapFraction: number) => Channels; corners?: CornerDrive[] }

const FRAME_METRES = 5;
const CORNER_SPACING = 300;
const CORNER_LENGTH = 100;

const packet = (overrides: Channels) => ({
  gameId: "acc", DistanceTraveled: 0, CurrentLap: 0, Speed: 50, Brake: 0, Accel: 0, Steer: 0,
  TireSlipRatioFL: 0, TireSlipRatioFR: 0, TireSlipRatioRL: 0, TireSlipRatioRR: 0,
  TireSlipAngleFL: 0, TireSlipAngleFR: 0, TireSlipAngleRL: 0, TireSlipAngleRR: 0,
  NormSuspensionTravelFL: 0, NormSuspensionTravelFR: 0, NormSuspensionTravelRL: 0, NormSuspensionTravelRR: 0,
  WheelOnRumbleStripFL: 0, WheelOnRumbleStripFR: 0, WheelOnRumbleStripRL: 0, WheelOnRumbleStripRR: 0,
  TirePressureFrontLeft: 27.5, TirePressureFrontRight: 27.5, TirePressureRearLeft: 27.5, TirePressureRearRight: 27.5,
  TireTempFL: 0, TireTempFR: 0, TireTempRL: 0, TireTempRR: 0,
  ...overrides,
}) as TelemetryPacket;

/** One frame every 5 m and 0.05 s. Corner speeds come from the frames only, as on a track with curated corners. */
function drive({ gameId = "acc", base = () => ({}), corners: drives = [{}] }: Drive, lapId = 1) {
  const corners: Corner[] = drives.map((_, position) => {
    const distanceStart = CORNER_LENGTH + position * CORNER_SPACING;
    return { index: position + 1, label: `T${position + 1}`, distanceStart, distanceEnd: distanceStart + CORNER_LENGTH };
  });
  const length = drives.length * CORNER_SPACING + CORNER_LENGTH;
  const packets: TelemetryPacket[] = [];
  for (let distance = 0; distance <= length; distance += FRAME_METRES) {
    const position = corners.findIndex(({ distanceStart, distanceEnd }) => distance >= distanceStart && distance <= distanceEnd);
    const corner = drives[position];
    const frame = position < 0 ? 0 : (distance - corners[position]!.distanceStart) / FRAME_METRES;
    packets.push(packet({
      gameId, DistanceTraveled: distance, CurrentLap: packets.length * 0.05, ...base(distance / length),
      ...(corner && { Speed: (corner.kph ?? 80) / 3.6, ...(frame < 7 ? corner.entry : frame < 14 ? corner.mid : corner.exit) }),
    }));
  }
  return { gameId, carModel: "", lapId, packets, corners, symptoms: telemetryToSymptoms(packets, corners) };
}

const asStintLap = ({ lapId, packets, symptoms }: ReturnType<typeof drive>): StintLap => ({ lapId, packets, symptoms });

function explain(lap: Drive, stint?: { early: Drive; late: Drive }) {
  return buildCauseTrees({
    ...drive(lap),
    stint: stint ? { early: asStintLap(drive(stint.early, 2)), late: asStintLap(drive(stint.late, 3)) } : null,
  }, () => ({ intent: null, noIntentReason: "not-proposed" }));
}

function treeOf(result: ReturnType<typeof explain>, kind: SymptomTreeKind): SymptomCauseTree {
  const found = result.trees.filter((tree) => tree.kind === kind);
  expect(found.map(({ kind: treeKind }) => treeKind)).toEqual([kind]);
  return found[0]!;
}

const causeIds = ({ causes }: SymptomCauseTree) => causes.map(({ id }) => id);
const causeIn = ({ causes }: SymptomCauseTree, id: CauseId) => causes.find((cause) => cause.id === id);
const evidenceIn = (tree: SymptomCauseTree, id: CauseId) => causeIn(tree, id)?.evidence.map(({ id: evidence, finding, effect }) => [evidence, finding, effect]);

const frontSlide = { TireSlipAngleFL: 0.06, TireSlipAngleFR: 0.06 };
const rearSlide = { TireSlipAngleRL: 0.06, TireSlipAngleRR: 0.06 };
const spinning = { Accel: 255, TireSlipRatioRL: 0.3, TireSlipRatioRR: 0.3 };
const lockedFront = { Brake: 255, TireSlipRatioFL: -0.3 };
const highPressure = { TirePressureFrontLeft: 30 };
const coreTemps = (celsius: number) => ({ acc: { tireCompound: "dry_compound", tireCoreTemp: [celsius, celsius, celsius, celsius] } as TelemetryPacket["acc"] });
const lmu = (values: Partial<NonNullable<TelemetryPacket["lmu"]>>) => ({ lmu: { vehicleClass: 0, carId: "", carName: "", ...values } as TelemetryPacket["lmu"] });
const draining = (lapFraction: number) => lmu({ virtualEnergy: 0.09 - lapFraction * 0.06 });

const LAP_WITH: Record<SymptomTreeKind, Drive> = {
  "entry-understeer": { corners: [{ entry: frontSlide }] },
  "entry-oversteer": { corners: [{ entry: rearSlide }] },
  "mid-understeer": { corners: [{ mid: frontSlide }] },
  "mid-oversteer": { corners: [{ mid: rearSlide }] },
  "fast-understeer": { corners: [{ kph: 210, mid: frontSlide }] },
  "fast-oversteer": { corners: [{ kph: 210, mid: rearSlide }] },
  "power-understeer": { corners: [{ exit: frontSlide }] },
  "exit-oversteer": { corners: [{ exit: rearSlide }] },
  "exit-wheelspin": { corners: [{ exit: spinning }] },
  "front-lockup": { corners: [{ entry: lockedFront }] },
  "bump-instability": { corners: [{ mid: { NormSuspensionTravelFL: 0.99 } }] },
  "pressure-high": { base: () => highPressure },
  "tyres-cold": { base: () => coreTemps(60) },
  "energy-shortfall": { gameId: "lmu", base: draining },
};

test.each([...TREE_KINDS])("%s has competing causes, or one cause and what would test it", (kind) => {
  const tree = treeOf(explain(LAP_WITH[kind]), kind);
  expect(tree.causes.length).toBeGreaterThan(0);
  if (tree.causes.length === 1) {
    expect(tree.verdict).toBe("inconclusive");
    expect(tree.undecidedBy.length).toBeGreaterThan(0);
  }
  for (const { score, evidence } of tree.causes) {
    const count = (wanted: string) => evidence.filter(({ effect }) => effect === wanted).length;
    expect(score).toBe(2 * (count("supports") - count("contradicts")));
    expect(evidence[0]!.id).toBe("symptom");
    for (const { values } of evidence) for (const { value } of values) expect(Number.isFinite(value)).toBe(true);
  }
});

describe("fast corners against the others", () => {
  const corners = (slow: CornerDrive, fast: CornerDrive) => ({ corners: [{ kph: 80, ...slow }, { kph: 90, ...slow }, { kph: 200, ...fast }, { kph: 220, ...fast }] });

  test("understeer in the fast corners only puts aero first and speaks against the mechanical cause", () => {
    const { trees } = explain(corners({}, { mid: frontSlide }));
    expect(trees.map(({ kind, corner }) => [kind, corner])).toEqual([["fast-understeer", "T3"], ["fast-understeer", "T4"]]);
    for (const tree of trees) {
      expect(tree.verdict).toBe("ranked");
      expect(causeIds(tree)).toEqual(["aero-balance-rearward", "front-mechanical"]);
      expect(evidenceIn(tree, "aero-balance-rearward")).toContainEqual(["speed-spread", "fast-only", "supports"]);
      expect(evidenceIn(tree, "front-mechanical")).toContainEqual(["speed-spread", "fast-only", "contradicts"]);
    }
  });

  test("understeer at every speed puts the mechanical cause first", () => {
    const { trees } = explain(corners({ mid: frontSlide }, { mid: frontSlide }));
    expect(trees).toHaveLength(4);
    for (const tree of trees) {
      expect(tree.verdict).toBe("ranked");
      expect(causeIds(tree)).toEqual(["front-mechanical", "aero-balance-rearward"]);
    }
  });

  test("a track without fast corners leaves both causes open and says why", () => {
    const tree = treeOf(explain({ corners: [{ mid: frontSlide }, {}, {}] }), "mid-understeer");
    expect(tree.verdict).toBe("inconclusive");
    expect(causeIds(tree)).toEqual(["front-mechanical", "aero-balance-rearward"]);
    expect(tree.causes.map(({ score }) => score)).toEqual([0, 0]);
    expect(tree.undecidedBy).toContainEqual({ id: "speed-spread", reason: "not-enough-corners" });
  });
});

describe("symptoms in one corner", () => {
  test("a lockup and understeer in one phase get their own trees", () => {
    const { trees } = explain({ corners: [{ entry: { ...lockedFront, ...frontSlide } }] });
    expect(trees.map(({ kind, symptomIds }) => [kind, symptomIds])).toEqual([
      ["entry-understeer", ["c1:entry:understeer"]], ["front-lockup", ["c1:entry:brake-lockup"]],
    ]);
  });

  test("wheelspin that also slides the rear is one event", () => {
    const { trees } = explain({ corners: [{ exit: { ...spinning, ...rearSlide } }] });
    expect(trees.map(({ kind, symptomIds }) => [kind, symptomIds])).toEqual([["exit-wheelspin", ["c1:exit:wheelspin", "c1:exit:oversteer"]]]);
  });

  test("a lockup of the rear wheels alone gets no front-lockup tree", () => {
    const { trees } = explain({ corners: [{ entry: { Brake: 255, TireSlipRatioRL: -0.3 } }] });
    expect(trees).toEqual([]);
  });

  test("corners that share a label keep separate trees", () => {
    const lap = drive({ corners: [{ mid: frontSlide }, { mid: frontSlide }] });
    const corners = lap.corners.map((corner) => ({ ...corner, label: "Chicane" }));
    const { trees } = buildCauseTrees({ ...lap, corners, symptoms: telemetryToSymptoms(lap.packets, corners), stint: null }, () => ({ intent: null, noIntentReason: "not-proposed" }));
    expect(trees.map(({ id, corner }) => [id, corner])).toEqual([["c1:mid:understeer", "Chicane"], ["c2:mid:understeer", "Chicane"]]);
  });
});

describe("driving causes", () => {
  const exitWith = (exit: Channels) => treeOf(explain({ corners: [{ exit: { ...rearSlide, ...exit } }] }), "exit-oversteer");

  test("a quick throttle is a cause without any setup change", () => {
    const cause = causeIn(exitWith({ Accel: 255 }), "driver-throttle")!;
    expect(cause.category).toBe("driver");
    expect("change" in cause).toBe(false);
  });

  test("a lap without a throttle application does not blame the driver", () => {
    expect(causeIn(exitWith({ Accel: 51 }), "driver-throttle")).toBeUndefined();
  });

  test("squeezing the throttle on is not quick, however small its first step", () => {
    const { packets, corners, ...lap } = drive({ corners: [{ exit: rearSlide }] });
    const pedal = [0, 1, 4, 10, 20, 40, 70, 100, 130, 160, 190, 220, 240, 255];
    const midStart = packets.findIndex(({ DistanceTraveled }) => DistanceTraveled >= corners[0]!.distanceStart) + 7;
    const squeezed = packets.map((p, index) => ({ ...p, CurrentLap: index * 0.1, Accel: pedal[index - midStart] ?? 0 }));
    const trees = buildCauseTrees({ ...lap, packets: squeezed, corners, symptoms: telemetryToSymptoms(squeezed, corners), stint: null }, () => ({ intent: null, noIntentReason: "not-proposed" }));
    expect(causeIn(treeOf(trees, "exit-oversteer"), "driver-throttle")).toBeUndefined();
  });

  const focus: Drive = { corners: [{ entry: { Speed: 30 }, mid: { Speed: 20, ...frontSlide }, exit: { Speed: 22 } }] };
  const slowerEntry: Drive = { corners: [{ entry: { Speed: 25 }, mid: { Speed: 20 }, exit: { Speed: 22 } }] };

  test("a faster entry than the other laps, with no more speed at the apex, points at the entry", () => {
    const tree = treeOf(explain(focus, { early: slowerEntry, late: slowerEntry }), "mid-understeer");
    expect(evidenceIn(tree, "driver-entry-speed")).toContainEqual(["entry-speed", "high", "supports"]);
  });

  test("without comparison laps the entry is not judged", () => {
    expect(causeIn(treeOf(explain(focus), "mid-understeer"), "driver-entry-speed")).toBeUndefined();
  });

  test("the focused lap is never compared with itself", () => {
    const lap = drive(focus);
    const { trees: [tree] } = buildCauseTrees({ ...lap, stint: { early: asStintLap(drive(slowerEntry, 2)), late: asStintLap(lap) } }, () => ({ intent: null, noIntentReason: "not-proposed" }));
    const entry = causeIn(tree!, "driver-entry-speed")!.evidence.find(({ id }) => id === "entry-speed")!;
    expect(entry.values[0].reference).toBeCloseTo(90, 5);
  });
});

describe("tires over a stint", () => {
  const cold: Drive = LAP_WITH["tyres-cold"];
  const warm: Drive = { base: () => coreTemps(85) };

  test("tires that are cold early only have not warmed up; cold all stint, they are not worked enough", () => {
    const early = treeOf(explain(cold, { early: cold, late: warm }), "tyres-cold");
    expect([early.verdict, causeIds(early)[0]]).toEqual(["ranked", "tyre-warm-up"]);
    const always = treeOf(explain(cold, { early: cold, late: cold }), "tyres-cold");
    expect([always.verdict, causeIds(always)[0]]).toEqual(["ranked", "tyre-energy-low"]);
  });

  test("a high pressure without tire temperatures names the cause it cannot check", () => {
    const tree = treeOf(explain(LAP_WITH["pressure-high"]), "pressure-high");
    expect(causeIds(tree)).toEqual(["cold-pressure-high"]);
    expect(tree.unavailable).toEqual([{ id: "tyre-overheating", missing: "axle-temperature" }]);
    expect(tree.undecidedBy).toContainEqual({ id: "stint-spread", reason: "not-enough-laps" });
  });

  test("a stint lap without pressure readings counts as missing, not as a change", () => {
    const unread: Drive = { base: () => ({ TirePressureFrontLeft: NaN, TirePressureFrontRight: NaN, TirePressureRearLeft: NaN, TirePressureRearRight: NaN }) };
    const lap = LAP_WITH["pressure-high"];
    const tree = treeOf(explain(lap, { early: unread, late: lap }), "pressure-high");
    expect(tree.undecidedBy).toContainEqual({ id: "pressure-gain", reason: "channel-unavailable" });
    expect(explain(unread).trees).toEqual([]);
  });

  test("only the game with a known pressure target explains pressures", () => {
    const { trees, unmeasurable } = explain({ gameId: "fm-2023", base: () => highPressure });
    expect(trees).toEqual([]);
    expect(unmeasurable).toContain("pressure-high");
  });
});

describe("hybrid cars", () => {
  const braking = (car: Parameters<typeof lmu>[0]): Drive => ({ gameId: "lmu", base: () => lmu(car), corners: [{ entry: { ...lockedFront, ...rearSlide } }] });
  const hybridCauses = (car: Parameters<typeof lmu>[0]) => {
    const { trees } = explain(braking(car));
    expect(trees.map(({ kind }) => kind)).toEqual(["entry-oversteer", "front-lockup"]);
    return {
      shown: trees.flatMap(causeIds).filter((id) => id.startsWith("hybrid")),
      unavailable: trees.flatMap(({ unavailable }) => unavailable.map(({ id }) => id)).filter((id) => id.startsWith("hybrid")),
    };
  };

  test("recovery is a cause on the axle that recovers", () => {
    expect(hybridCauses({ carId: "porsche_963_2023", regenKw: 100 }).shown).toEqual(["hybrid-rear-regen"]);
    expect(hybridCauses({ carId: "ferrari_499p_2023", regenKw: 100 }).shown).toEqual(["hybrid-front-regen"]);
  });

  test("an unknown car, another class or a lap without the channel shows nothing about hybrids", () => {
    const nothing = { shown: [], unavailable: [] };
    expect(hybridCauses({ carId: "someone_new_2030", regenKw: 100 })).toEqual(nothing);
    expect(hybridCauses({ vehicleClass: 5, carId: "porsche_963_2023", regenKw: 100 })).toEqual(nothing);
    expect(hybridCauses({ carId: "porsche_963_2023" })).toEqual(nothing);
  });

  test("drive to the front axle is a cause of understeer under power", () => {
    const tree = treeOf(explain({ gameId: "lmu", base: () => lmu({ carId: "ferrari_499p_2023", motorTorque: 80 }), corners: [{ exit: { Accel: 255, ...frontSlide } }] }), "power-understeer");
    expect(evidenceIn(tree, "hybrid-front-deploy")).toContainEqual(["deploy-torque", "high", "supports"]);
  });

  test("a car that reports no virtual energy has no shortfall", () => {
    const { trees, unmeasurable } = explain({ gameId: "lmu", base: () => lmu({ virtualEnergy: 0 }) });
    expect(trees).toEqual([]);
    expect(unmeasurable).not.toContain("energy-shortfall");
  });
});

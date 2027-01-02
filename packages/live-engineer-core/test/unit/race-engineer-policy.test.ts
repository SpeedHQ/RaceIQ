import { describe, expect, test } from "bun:test";
import { renderRaceEngineerEvent } from "../../src/live-engineer-renderer";
import { RaceEnginePolicy } from "@raceiq/live-engineer-core/race-engineer/policy";
import type { RaceEventBatchV1, RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { raceEventSource, type SpotterObservationV1 } from "@raceiq/live-engineer-core/race-events/contracts";

type Family = "DamageReporting" | "FlagsMonitor" | "Timings";
interface Step { time: number; events?: RaceEventV1[]; pit?: boolean; formation?: boolean; lap?: number; stale?: Family[]; rearmed?: Family[]; spotter?: SpotterObservationV1 }

const raceEvent = (family: Family, eventKey: RaceEventV1["eventKey"], time: number, payload: Record<string, unknown>): RaceEventV1 =>
  ({ eventKey, family, eventId: `s/1/${time}/${family}/${eventKey}/0`, sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, source: raceEventSource(family), payload, evidenceSemanticIds: [] }) as RaceEventV1;
const damage = (time: number, component: string, level: number | null, value = 1) => raceEvent("DamageReporting", "damage-reported", time, { component, level, value, critical: false });
const flag = (
  time: number, previous: string, current: string | null,
  sector?: number, sectors?: readonly number[], clearedSector?: number, clearedSectors?: readonly number[],
) => raceEvent("FlagsMonitor", "flag-change", time, {
  previous, current,
  ...(sector === undefined ? {} : { sector }),
  ...(sectors === undefined ? {} : { sectors }),
  ...(clearedSector === undefined ? {} : { clearedSector }),
  ...(clearedSectors === undefined ? {} : { clearedSectors }),
});

const batchOf = (game: string, step: Step): RaceEventBatchV1 => ({
  streamId: "s", sessionId: "s", timelineEpoch: 1, sourceSequence: step.time, sessionTimeMs: step.time,
  context: { simulator: game, sessionActive: true, formation: step.formation ?? false, caution: false, pit: step.pit ?? false, spectating: false, ...(step.spotter ? { spotter: step.spotter } : {}) },
  lifecycle: { rearmed: step.rearmed ?? [], stale: step.stale ?? [] },
  semanticFrame: { values: step.lap === undefined ? [] : [{ semanticId: "timing.lap-number", state: "ok", value: step.lap }] } as never,
  events: step.events ?? [],
}) as RaceEventBatchV1;

const run = (game: string, steps: Step[], policy = new RaceEnginePolicy(game as never)) =>
  steps.map((step) => policy.evaluate(batchOf(game, step), () => 0).submissions.map(({ event, priority }) => [event.eventKey, event.payload.component ?? event.payload.current, event.payload.reminder ?? false, priority]));

describe("white flag and slow car", () => {
  const slow = (time: number) => raceEvent("Timings", "hazard-slow-ahead", time, { carCount: 1, distanceM: 200 });
  const spoken = (steps: Step[]) => run("ac-evo", steps).flat().map(([key]) => key);

  test("a white flag does not repeat a slow-car call, but never hides where the slow car is", () => {
    expect(spoken([{ time: 0, events: [flag(0, "green", "white")] }, { time: 500 }, { time: 1_500, events: [slow(1_500)] }])).toEqual(["flag-change", "hazard-slow-ahead"]);
    expect(spoken([{ time: 0, events: [slow(0)] }, { time: 1_000, events: [flag(1_000, "green", "white")] }, { time: 1_500 }])).toEqual(["hazard-slow-ahead"]);
  });

  test("a later slow car is called again", () => {
    expect(spoken([{ time: 0, events: [flag(0, "green", "white")] }, { time: 500 }, { time: 8_000, events: [slow(8_000)] }])).toEqual(["flag-change", "hazard-slow-ahead"]);
  });
});

describe("damage policy", () => {
  const damageCalls = (steps: Step[]) => {
    const policy = new RaceEnginePolicy("ac-evo" as never);
    return steps.map((step) => policy.evaluate(batchOf("ac-evo", step), () => 0).submissions.map(({ event }) => event));
  };

  test("parts hurt in one crash are one call at the worst level", () => {
    const out = damageCalls([
      { time: 0, events: [damage(0, "front-bodywork", 1, 20), damage(0, "front-left-suspension", 2, 40)] },
      { time: 1_000, events: [damage(1_000, "left-bodywork", 1, 12)] }, { time: 3_000 }, { time: 4_000 }, { time: 12_000 },
    ]);
    expect(out.map((step) => step.length)).toEqual([0, 0, 0, 1, 0]);
    const call = out[3]![0]!;
    expect(call.payload).toMatchObject({ component: "front-left-suspension", level: 2, others: ["front-bodywork", "left-bodywork"] });
    expect(call.payload.stopFor).toEqual(["front-left-suspension"]);
    expect(renderRaceEngineerEvent(call)?.text).toBe("Critical damage: front-left suspension, front and left side. Box for repairs.");
  });

  test("heavy suspension damage is urgent, heavy aero damage is not", () => {
    for (const [component, priority] of [["front-left-suspension", "high"], ["front-bodywork", "normal"]] as const) {
      const out = run("ac-evo", [{ time: 0, events: [damage(0, component, component === "front-bodywork" ? 1 : 2, 40)] }, { time: 3_000 }]);
      expect(out[1]).toEqual([["damage-reported", component, false, priority]]);
    }
  });

  test("heavy damage to one suspension corner asks for a stop, light damage does not", () => {
    for (const [level, stops] of [[1, false], [2, true], [3, true]] as const) {
      const out = damageCalls([{ time: 0, events: [damage(0, "front-left-suspension", level, 40)] }, { time: 3_000 }]);
      expect(/\b[Bb]ox\b/.test(renderRaceEngineerEvent(out[1]![0]!)!.text), `level ${level}`).toBe(stops);
    }
  });

  test("damage on more than three parts is one short call", () => {
    const parts = ["front-bodywork", "rear-bodywork", "left-bodywork", "right-bodywork"];
    const out = damageCalls([{ time: 0, events: parts.map((part) => damage(0, part, 1, 20)) }, { time: 3_000 }, { time: 9_000 }]);
    expect(out.map((step) => step.length)).toEqual([0, 1, 0]);
    expect(renderRaceEngineerEvent(out[1]![0]!)?.text).toBe("Light damage all over the car. Keep going.");
  });

  test("a part that keeps changing does not hold the call back beyond six seconds", () => {
    const flicker = [1, 2, 1, 2].map((level, index) => ({ time: (index + 1) * 2_000, events: [damage((index + 1) * 2_000, "front-left-suspension", level, 30)] }));
    const out = damageCalls([{ time: 0, events: [damage(0, "front-bodywork", 1, 20)] }, ...flicker]);
    expect(out.map((step) => step.map((event) => event.payload.component))).toEqual([[], [], [], ["front-bodywork"], []]);
  });

  test("a further ten-point hit on damaged bodywork is spoken, smaller creep is not", () => {
    const out = run("ac-evo", [
      { time: 0, events: [damage(0, "front-bodywork", 1, 19.4)] }, { time: 3_000 },
      { time: 10_000, events: [damage(10_000, "front-bodywork", 1, 25)] }, { time: 14_000 },
      { time: 20_000, events: [damage(20_000, "front-bodywork", 1, 32.3)] }, { time: 23_000 },
    ]);
    expect(out.map((step) => step.length)).toEqual([0, 1, 0, 0, 0, 1]);
  });
  test("speaks a settled zone only after 3000 ms and only once per level", () => {
    const out = run("f1-2025", [
      { time: 0, events: [damage(0, "rear-wing", 1, 10)] }, { time: 2999 }, { time: 3000 }, { time: 4000 },
    ]);
    expect(out).toEqual([[], [], [["damage-reported", "rear-wing", false, "normal"]], []]);
  });

  test("a level change restarts the settle window", () => {
    const out = run("f1-2025", [
      { time: 0, events: [damage(0, "rear-wing", 1, 10)] }, { time: 2000, events: [damage(2000, "rear-wing", 2, 40)] }, { time: 4999 }, { time: 5000 },
    ]);
    expect(out.map((step) => step.length)).toEqual([0, 0, 0, 1]);
  });

  test("a detached wheel outranks a flat tyre on the same corner and the flat tyre stays silent", () => {
    const out = run("lmu", [
      { time: 0, events: [damage(0, "front-left-tyre-flat", 1), damage(0, "front-left-wheel-detached", 1)] }, { time: 3000 }, { time: 7000 },
    ]);
    expect(out[1]).toEqual([["damage-reported", "front-left-wheel-detached", false, "high"]]);
    expect(out[2]).toEqual([]);
  });

  test("reset forgets reported zones so the same level can be spoken again", () => {
    const policy = new RaceEnginePolicy("f1-2025");
    const first = run("f1-2025", [{ time: 0, events: [damage(0, "rear-wing", 1, 10)] }, { time: 3000 }], policy);
    expect(first[1]).toHaveLength(1);
    policy.reset();
    const second = run("f1-2025", [{ time: 10000, events: [damage(10000, "rear-wing", 1, 10)] }, { time: 13000 }], policy);
    expect(second[1]).toHaveLength(1);
  });

  test("mechanical damage leads the call when bodywork is hurt in the same crash", () => {
    const out = run("ac-evo", [
      { time: 0, events: [damage(0, "front-bodywork", 1, 76), damage(0, "front-left-suspension", 1, 6.8)] }, { time: 3000 }, { time: 3500 },
    ]);
    expect(out[1]).toEqual([["damage-reported", "front-left-suspension", false, "normal"]]);
    expect(out[2]).toEqual([]);
  });

  test("bodywork speaks again only when its raw reading at least doubles", () => {
    const out = run("ac-evo", [
      { time: 0, events: [damage(0, "front-bodywork", 1, 10)] }, { time: 3000 },
      { time: 5000, events: [damage(5000, "front-bodywork", 1, 15)] }, { time: 9000 },
      { time: 10000, events: [damage(10000, "front-bodywork", 1, 25)] }, { time: 14000 },
    ]);
    expect(out[1]).toEqual([["damage-reported", "front-bodywork", false, "normal"]]);
    expect(out[3]).toEqual([]);
    expect(out[5]).toEqual([["damage-reported", "front-bodywork", false, "normal"]]);
  });
});

describe("hazard policy", () => {
  const at = (eventKey: RaceEventV1["eventKey"], time: number, carCount = 1) => ({ time, events: [raceEvent("Timings", eventKey, time, { carCount, distanceM: 200 })] });
  const spoken = (...steps: Step[]) => run("ac-evo", steps).flat().map(([key]) => key);

  test("a slow or stopped car and an incident are the highest priority callouts and go stale in 4 s", () => {
    const { rules } = new RaceEnginePolicy("ac-evo");
    for (const key of ["hazard-stopped-ahead", "hazard-slow-ahead", "incident-crash", "incident-pileup"] as const)
      expect(rules[key]).toMatchObject({ priority: "high", expiresMs: 4_000 });
  });

  test("a stopped car already called is not called again as an incident", () => {
    expect(spoken(at("hazard-stopped-ahead", 1_000), at("incident-crash", 1_500), at("incident-crash", 11_000))).toEqual(["hazard-stopped-ahead", "incident-crash"]);
  });

  test("one stopped car that turns into a pileup is called again, a group already called is not", () => {
    expect(spoken(at("hazard-stopped-ahead", 1_000), at("incident-pileup", 3_000))).toEqual(["hazard-stopped-ahead", "incident-pileup"]);
    expect(spoken(at("hazard-stopped-ahead", 1_000, 3), at("incident-pileup", 3_000))).toEqual(["hazard-stopped-ahead"]);
  });
});

describe("flag policy", () => {
  test("a flag is spoken after the 500 ms settle", () => {
    const out = run("acc", [{ time: 0, events: [flag(0, "green", "yellow")] }, { time: 499 }, { time: 500 }]);
    expect(out).toEqual([[], [], [["flag-change", "yellow", false, "normal"]]]);
  });

  test("a flag that reverts before settling is never spoken", () => {
    const out = run("acc", [{ time: 0, events: [flag(0, "green", "yellow")] }, { time: 200, events: [flag(200, "yellow", "green")] }, { time: 900 }]);
    expect(out.flat()).toEqual([]);
  });

  test("red and black flags are spoken immediately", () => {
    expect(run("acc", [{ time: 0, events: [flag(0, "green", "red")] }])[0]).toHaveLength(1);
    expect(run("acc", [{ time: 0, events: [flag(0, "green", "black")] }])[0]).toHaveLength(1);
  });

  test("preserves the active sector through settlement and speaks a sector change again", () => {
    const policy = new RaceEnginePolicy("lmu");
    const evaluate = (step: Step) => policy.evaluate(batchOf("lmu", step), () => 0).submissions.map(({ event }) => event.payload);
    expect(evaluate({ time: 0, events: [flag(0, "green", "yellow", 1)] })).toEqual([]);
    expect(evaluate({ time: 500 })).toEqual([{ previous: "green", current: "yellow", sector: 1 }]);
    expect(evaluate({ time: 1000, events: [flag(1000, "yellow", "yellow", 2)] })).toEqual([]);
    expect(evaluate({ time: 1500 })).toEqual([{ previous: "yellow", current: "yellow", sector: 2, clearedSector: 1 }]);
    expect(evaluate({ time: 2000, events: [flag(2000, "yellow", "yellow", undefined, [1, 2])] })).toEqual([]);
    expect(evaluate({ time: 2500 })).toEqual([{ previous: "yellow", current: "yellow", sectors: [1, 2] }]);
    expect(evaluate({ time: 3000, events: [flag(3000, "yellow", "yellow", undefined, [1, 2])] })).toEqual([]);
    expect(evaluate({ time: 3500, events: [flag(3500, "yellow", "yellow", undefined, [1, 2, 3])] })).toEqual([]);
    expect(evaluate({ time: 4000 })).toEqual([{ previous: "yellow", current: "yellow", sectors: [1, 2, 3] }]);
    expect(evaluate({ time: 4500, events: [flag(4500, "yellow", "yellow", 2, undefined, undefined, [1, 3])] })).toEqual([]);
    expect(evaluate({ time: 5000 })).toEqual([{ previous: "yellow", current: "yellow", sector: 2, clearedSectors: [1, 3] }]);
    expect(evaluate({ time: 5500, events: [flag(5500, "yellow", "yellow", 2, undefined, 4)] })).toEqual([]);
    expect(evaluate({ time: 6000 })).toEqual([]);
  });

  test("a sector that yellows and clears inside the settle window is silent", () => {
    const out = run("lmu", [
      { time: 0, events: [flag(0, "green", "yellow", 1)] }, { time: 900 },
      { time: 1000, events: [flag(1000, "yellow", "yellow", undefined, [1, 2])] },
      { time: 1100, events: [flag(1100, "yellow", "yellow", 1, undefined, 2)] }, { time: 2000 },
    ]);
    expect(out.map((step) => step.length)).toEqual([0, 1, 0, 0, 0]);
  });

  test.each([
    { name: "a cleared sector", events: [flag(1000, "yellow", "yellow", 2, undefined, 1)] },
    {
      name: "only the sector cleared since the last announcement",
      events: [flag(1000, "yellow", "yellow", undefined, [1, 2, 3]), flag(1100, "yellow", "yellow", 2, undefined, undefined, [1, 3])],
    },
  ])("speaks $name", ({ events }) => {
    const policy = new RaceEnginePolicy("lmu");
    const evaluate = (step: Step) => policy.evaluate(batchOf("lmu", step), () => 0).submissions.map(({ event }) => event.payload);
    evaluate({ time: 0, events: [flag(0, "green", "yellow", undefined, [1, 2])] });
    evaluate({ time: 500 });
    for (const event of events) evaluate({ time: event.sessionTimeMs, events: [event] });
    expect(evaluate({ time: 2000 })).toEqual([{ previous: "yellow", current: "yellow", sector: 2, clearedSector: 1 }]);
  });

  test("a flicker on the first yellow event never clears an unannounced sector", () => {
    const policy = new RaceEnginePolicy("lmu");
    const evaluate = (step: Step) => policy.evaluate(batchOf("lmu", step), () => 0).submissions.map(({ event }) => event.payload);
    expect(evaluate({ time: 0, events: [flag(0, "yellow", "yellow", undefined, [1, 2])] })).toEqual([]);
    expect(evaluate({ time: 100, events: [flag(100, "yellow", "yellow", 1, undefined, 2)] })).toEqual([]);
    expect(evaluate({ time: 600 })).toEqual([{ previous: "yellow", current: "yellow", sector: 1 }]);
  });

  test("pit lane and formation block a pending flag until they clear", () => {
    const out = run("acc", [{ time: 0, events: [flag(0, "green", "red")], pit: true }, { time: 3000, formation: true }, { time: 3500 }]);
    expect(out.map((step) => step.length)).toEqual([0, 0, 1]);
  });

  test("a lost reading cancels the pending flag", () => {
    const out = run("acc", [{ time: 0, events: [flag(0, "green", "yellow")] }, { time: 100, events: [flag(100, "yellow", null)] }, { time: 900 }]);
    expect(out.flat()).toEqual([]);
  });

  test("mechanical flag reminds once on the lap after it was spoken", () => {
    const out = run("iracing", [
      { time: 0, events: [flag(0, "none", "repair")], lap: 3 }, { time: 500, lap: 3 }, { time: 1000, lap: 3 }, { time: 1500, lap: 4 }, { time: 2000, lap: 5 },
    ]);
    expect(out.map((step) => step.map((row) => row[2]))).toEqual([[], [false], [], [true], []]);
  });

  test("no reminder while the driver is in the pits", () => {
    const out = run("iracing", [
      { time: 0, events: [flag(0, "none", "repair")], lap: 3 }, { time: 500, lap: 3 }, { time: 1000, lap: 4, pit: true },
    ]);
    expect(out[2]).toEqual([]);
  });
});

describe("producer dropouts", () => {
  test("a flag that settled before the gap is spoken again when the family re-arms on the same flag", () => {
    const out = run("acc", [
      { time: 0, events: [flag(0, "green", "yellow")] }, { time: 600 },
      { time: 1000, stale: ["FlagsMonitor"] }, { time: 2000, rearmed: ["FlagsMonitor"] },
      { time: 3000, events: [flag(3000, "green", "yellow")] }, { time: 3600 },
    ]);
    expect(out.map((step) => step.length)).toEqual([0, 1, 0, 0, 0, 1]);
  });

  test("nothing settles while the family is stale, and a re-armed zone must settle again", () => {
    const out = run("f1-2025", [
      { time: 0, events: [damage(0, "rear-wing", 1, 10)] }, { time: 3000 },
      { time: 4000, stale: ["DamageReporting"] }, { time: 8000, stale: ["DamageReporting"] },
      { time: 9000, rearmed: ["DamageReporting"], events: [damage(9000, "rear-wing", 1, 10)] }, { time: 11999 }, { time: 12000 },
    ]);
    expect(out.map((step) => step.length)).toEqual([0, 1, 0, 0, 0, 0, 1]);
  });

  test("damage that is pending when the family goes stale is not spoken during the gap", () => {
    const out = run("f1-2025", [
      { time: 0, events: [damage(0, "rear-wing", 1, 10)] }, { time: 3500, stale: ["DamageReporting"] },
    ]);
    expect(out.flat()).toEqual([]);
  });
});

describe("policy decisions", () => {
  test("an event with no rule is reported instead of silently dropped", () => {
    const policy = new RaceEnginePolicy("acc");
    const unknown = raceEvent("FlagsMonitor", "not-a-real-event" as never, 0, {});
    const decision = policy.evaluate(batchOf("acc", { time: 0, events: [unknown] }), () => 0);
    expect(decision.noRule).toEqual([unknown]);
    expect(decision.submissions).toEqual([]);
  });

  test("a spotter callout and a race event in the same frame are both delivered", () => {
    const policy = new RaceEnginePolicy("acc");
    const sides: SpotterObservationV1 = { kind: "sides", left: ["car-1"], right: [], reset: false };
    policy.evaluate(batchOf("acc", { time: 0, spotter: sides }), () => 0);
    const decision = policy.evaluate(batchOf("acc", { time: 1000, events: [flag(1000, "green", "red")], spotter: sides }), () => 0);
    expect(decision.submissions.map(({ event }) => event.eventKey)).toEqual(["flag-change"]);
    expect(decision.spotter).toHaveLength(1);
  });
});

describe("policy independence from the producer", () => {
  test("silencing a rule drops its callouts without changing the events the policy was given", () => {
    const events = [flag(0, "green", "red")];
    const silent = new RaceEnginePolicy("acc");
    (silent.rules as Record<string, { speak: boolean }>)["flag-change"] = { ...silent.rules["flag-change"], speak: false };
    expect(run("acc", [{ time: 0, events }], silent)[0]).toEqual([]);
    expect(run("acc", [{ time: 0, events }])[0]).toHaveLength(1);
    expect(events).toEqual([flag(0, "green", "red")]);
  });
});

describe("risky driver context", () => {
  const timing = (eventKey: RaceEventV1["eventKey"], time: number, payload: Record<string, unknown>) => ({ ...raceEvent("DamageReporting", eventKey, time, payload), family: "Timings" }) as RaceEventV1;
  const gap = (time: number, riskReason: string | null) => timing("gap-behind-closing", time, { competitorIndex: 7, gapSeconds: 2, closingSPerLap: 0.8, closingSPerS: null, riskReason, riskLevel: riskReason ? "medium" : null });
  const risky = (time: number) => timing("risky-driver-behind", time, { carId: "7", driverName: null, carNumber: null, reason: "incidents", level: "medium" });
  const spoken = (steps: Step[]) => {
    const policy = new RaceEnginePolicy("ac-evo");
    return steps.map((step) => policy.evaluate(batchOf("ac-evo", step), () => 0).submissions.map(({ event }) => [event.eventKey, event.payload.riskReason ?? null]));
  };

  test("a gap call carrying the risk replaces the standalone risky-driver warning", () => {
    expect(spoken([{ time: 0, events: [gap(0, "incidents"), risky(0)] }, { time: 5_000, events: [risky(5_000)] }]))
      .toEqual([[["gap-behind-closing", "incidents"]], []]);
  });

  test("a gap call after the standalone warning drops the repeated risk context until the repeat window ends", () => {
    expect(spoken([{ time: 0, events: [risky(0)] }, { time: 30_000, events: [gap(30_000, "incidents")] }, { time: 120_000, events: [gap(120_000, "incidents")] }]))
      .toEqual([[["risky-driver-behind", null]], [["gap-behind-closing", null]], [["gap-behind-closing", "incidents"]]]);
  });
});

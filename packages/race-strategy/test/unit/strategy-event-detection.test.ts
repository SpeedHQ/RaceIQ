import { describe, expect, test } from "bun:test";
import type { DamageState, PitLaneEntry, PitStopRecord } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { detectStrategyEvents, strategyChangeView, type PlanChange, type StrategyChangeInput, type StrategyChangeView } from "@raceiq/race-strategy-core/server/strategy-event-detection";

const AT = "2026-01-01T00:00:00.000Z";
const base: StrategyChangeView = { planId: "plan-a", active: "planned", activeFeasible: true, stopLimitExceeded: false, wetness: "dry", damageStatus: "none", damageAdvice: null, boxLap: null, entryLaps: [] };
const zeroChannels = { floorDamage: 0 };

function damage(status: DamageState["status"], advice: DamageState["advice"] = null): DamageState {
  return { damaged: status !== "none", sinceLap: status === "none" ? null : 7, channels: status === "none" ? zeroChannels : { floorDamage: 4 }, status, costSecondsPerLap: status === "measured" ? 1.5 : null, costStandardError: status === "measured" ? 0.2 : null, lapsMeasured: status === "measured" ? 2 : 0, costToFlagSeconds: null, repairSeconds: 25, repairSource: "settings", advice };
}

function stopRecord(lap: number): PitStopRecord {
  return {
    ordinal: 1, lap, planStintIndex: 1, service: { fuelAdded: 30, tyresChanged: [true, true, true, true], energyAdded: null },
    fittedCompounds: ["Medium", "Medium", "Medium", "Medium"], tyreVerdict: [0, 1, 2, 3].map(() => ({ change: "match", compound: "match" })) as PitStopRecord["tyreVerdict"], plannedLap: 20, measured: null,
  };
}

function detect(change: Partial<StrategyChangeView>, extra: Partial<StrategyChangeInput> = {}) {
  const after = { ...base, ...change };
  return detectStrategyEvents({ lap: 21, at: AT, before: base, after, entries: [], stops: [], planChange: null, offPlanReason: null, damage: null, offer: null, box: null, ...extra });
}

const replacement: PlanChange = { kind: "created", reason: "skipped-stop", nextStopLap: 40, remainingStops: 1, projectedFinishSeconds: 5400 };

describe("C23 strategy events, Q19 one event per change", () => {
  test("Q19 no change between snapshots gives no event", () => {
    expect(detect({})).toEqual([]);
  });

  test("Q19 each changed field gives exactly its matching event", () => {
    const keys = (change: Partial<StrategyChangeView>, extra: Partial<StrategyChangeInput> = {}) => detect(change, extra).map((draft) => draft.eventKey);
    expect(keys({ active: "recalculated" }, { offer: { gainSeconds: 12, nextStopLap: 18, stops: 2 } })).toEqual(["faster-plan-offered"]);
    expect(keys({ stopLimitExceeded: true }, { stops: [stopRecord(20)] })).toEqual(["stop-limit-exceeded"]);
    expect(keys({ wetness: "wet" })).toEqual(["conditions-changed"]);
    expect(keys({ activeFeasible: false }, { offPlanReason: "infeasible" })).toEqual(["off-plan", "no-feasible-plan"]);
    expect(keys({ damageStatus: "measuring" }, { damage: damage("measuring") })).toEqual(["damage-detected"]);
    expect(keys({ damageStatus: "measured" }, { damage: damage("measured") })).toEqual(["damage-measured"]);
    expect(keys({ damageStatus: "none" }, { before: { ...base, damageStatus: "measured" }, damage: damage("none") })).toEqual(["damage-repaired"]);
    expect(keys({ damageStatus: "measured", damageAdvice: "repair-at-next-stop" }, { before: { ...base, damageStatus: "measured" }, damage: damage("measured", "repair-at-next-stop"), })).toEqual(["repair-advice"]);
    expect(keys({ planId: "plan-live" }, { planChange: replacement })).toEqual(["replacement-plan-created"]);
    expect(keys({}, { planChange: { ...replacement, kind: "updated" } })).toEqual(["replacement-plan-updated"]);
    expect(keys({ planId: "plan-b" }, { planChange: { ...replacement, kind: "switched", reason: null } })).toEqual(["plan-switched"]);
    expect(keys({ active: "planned" }, { before: { ...base, active: "recalculated" } })).toEqual(["faster-plan-withdrawn"]);
    expect(keys({ boxLap: 25 }, { box: { lap: 25, gainSeconds: 8 } })).toEqual(["box-suggestion"]);
  });

  test("Q19 new pit-lane entries give one pit-stop, drive-through or stop-go event each, in lap order", () => {
    const entries: PitLaneEntry[] = [
      { lap: 20, kind: "pit-stop", stationarySeconds: 9, lossSeconds: null, stopOrdinal: 1 },
      { lap: 21, kind: "drive-through", stationarySeconds: 0, lossSeconds: null, stopOrdinal: null, penaltySeconds: 20 },
      { lap: 22, kind: "stop-go", stationarySeconds: 10, lossSeconds: null, stopOrdinal: null },
    ];
    const drafts = detect({ entryLaps: [20, 21, 22] }, { before: { ...base, entryLaps: [20] }, entries, stops: [stopRecord(20)] });
    expect(drafts.map((draft) => [draft.eventKey, draft.lap])).toEqual([["drive-through", 21], ["stop-go", 22]]);
    const first = detect({ entryLaps: [20] }, { entries: [entries[0]!], stops: [stopRecord(20)] });
    expect(first).toEqual([{
      lap: 20, at: AT, eventKey: "pit-stop", severity: "info", dedupeKey: "pit-stop:20",
      payload: { lap: 20, ordinal: 1, plannedLap: 20, fuelAdded: 30, tyresChangedFL: true, tyresChangedFR: true, tyresChangedRL: true, tyresChangedRR: true, stationarySeconds: 9, lossSeconds: null, inLapLossSeconds: null, outLapLossSeconds: null },
    }]);
  });

  test("C25 replacement-plan-created carries reason, next stop lap and projected finish", () => {
    const [off, created] = detect({ planId: "plan-live" }, { planChange: replacement, offPlanReason: "skipped-stop" });
    expect(off).toMatchObject({ eventKey: "off-plan", severity: "warning", payload: { reason: "skipped-stop" }, dedupeKey: "off-plan:21:skipped-stop" });
    expect(created).toMatchObject({
      eventKey: "replacement-plan-created", severity: "warning", dedupeKey: "replacement-plan-created:plan-live",
      payload: { planId: "plan-live", reason: "skipped-stop", nextStopLap: 40, remainingStops: 1, projectedFinishSeconds: 5400 },
    });
  });

  test("Q19 the first snapshot of a session is a baseline, not a change", () => {
    const view = strategyChangeView({ execution: null, damage: null, wetness: "wet", entries: [] });
    expect(detectStrategyEvents({ lap: 1, at: AT, before: null, after: view, entries: [], stops: [], planChange: null, offPlanReason: null, damage: null, offer: null, box: null })).toEqual([]);
  });
});

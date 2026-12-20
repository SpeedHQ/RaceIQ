import { describe, expect, test } from "bun:test";
import type { RacePlanBaseline, RacePlanInput, RacePlanStintInput } from "@raceiq/race-strategy-core/contracts/race-plan";
import { applyDraftOps, draftChanges, draftHolds, writeDraftChanges, type DraftOp, type DraftOpContext, type DraftOpsResult, type DraftSimulation } from "@raceiq/race-strategy-core/contracts/draft-ops";

function stint(endLap: number, compound: string): RacePlanStintInput {
  return { endLap, startFuel: 50, compounds: [compound, compound, compound, compound], sourceSessionId: null, sourceStintId: null };
}

function draftFixture(): RacePlanInput {
  return {
    name: "Race", gameId: "acc", carId: "car", trackId: "track", pi: null, totalLaps: 30, weather: "any", fuelUnit: "L", notes: "", generation: null,
    stints: [stint(10, "soft"), stint(20, "medium"), stint(30, "hard")],
  };
}

const simulationFixture: DraftSimulation = {
  generation: { fuelCapacity: 60, fuelReserve: 2, energyReserveFraction: 0 },
  totalLaps: 30,
  stints: [stint(15, "wet"), stint(30, "soft")],
  baseline: {} as RacePlanBaseline,
};

const context: DraftOpContext = {
  simulation: (id) => id === "sim-1" ? simulationFixture : undefined,
  regenerate: async () => { throw new Error("regenerate must not be called"); },
};

async function apply(draft: RacePlanInput, ops: DraftOp[]): Promise<DraftOpsResult> {
  return applyDraftOps(draft, ops, context);
}

function expectOk(result: DraftOpsResult) {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  return result;
}

describe("applyDraftOps", () => {
  test("a failing later op reports its index and leaves the original draft untouched", async () => {
    const draft = draftFixture();
    const before = structuredClone(draft);
    const result = await apply(draft, [{ op: "setNotes", notes: "pit early" }, { op: "setStint", index: 9, endLap: 12 }]);
    expect(result).toMatchObject({ ok: false, opIndex: 1, reason: "invalid-op" });
    expect(draft).toEqual(before);
  });

  test("insertStop then removeStop returns the original stints", async () => {
    const draft = draftFixture();
    const inserted = expectOk(await apply(draft, [{ op: "insertStop", atLap: 15 }]));
    expect(inserted.draft.stints.map((row) => row.endLap)).toEqual([10, 15, 20, 30]);
    expect(inserted.draft.stints.at(-1)!.endLap).toBe(inserted.draft.totalLaps);
    const roundTrip = expectOk(await apply(inserted.draft, [{ op: "removeStop", stopIndex: 2 }]));
    expect(roundTrip.draft.stints).toEqual(draft.stints);
  });

  test("insertStop on a stint's last lap is rejected", async () => {
    expect(await apply(draftFixture(), [{ op: "insertStop", atLap: 10 }])).toMatchObject({ ok: false, opIndex: 0, reason: "invalid-op" });
  });

  test("setTotalLaps moves the final stint end", async () => {
    const result = expectOk(await apply(draftFixture(), [{ op: "setTotalLaps", totalLaps: 40 }]));
    expect(result.draft.totalLaps).toBe(40);
    expect(result.draft.stints.map((row) => row.endLap)).toEqual([10, 20, 40]);
  });

  test("setTotalLaps below an earlier stint end fails the final layout check without an op index", async () => {
    expect(await apply(draftFixture(), [{ op: "setTotalLaps", totalLaps: 15 }])).toMatchObject({ ok: false, opIndex: null, reason: "invalid-op" });
  });

  test("applySimulation rejects an unknown id", async () => {
    expect(await apply(draftFixture(), [{ op: "applySimulation", simulationId: "missing" }])).toMatchObject({ ok: false, opIndex: 0, reason: "unknown-simulation" });
  });

  test("applySimulation replaces stints, generation and total laps and reports the baseline", async () => {
    const result = expectOk(await apply(draftFixture(), [{ op: "applySimulation", simulationId: "sim-1" }]));
    expect(result.draft.stints).toEqual(simulationFixture.stints);
    expect(result.draft.generation).toEqual(simulationFixture.generation);
    expect(result.baselines).toEqual([simulationFixture.baseline]);
    expect(result.changes.map((change) => change.path)).toContain("stints");
  });
});

describe("draftChanges", () => {
  test("same stint count yields per-stint field paths", async () => {
    const result = expectOk(await apply(draftFixture(), [{ op: "setStint", index: 0, endLap: 12 }, { op: "setStint", index: 1, startFuel: 40 }, { op: "setNotes", notes: "x" }]));
    expect(result.changes.map((change) => change.path).sort()).toEqual(["notes", "stints.0.endLap", "stints.1.startFuel"]);
  });

  test("different stint count yields the whole stints path", async () => {
    const result = expectOk(await apply(draftFixture(), [{ op: "insertStop", atLap: 5 }]));
    expect(result.changes.map((change) => change.path)).toEqual(["stints"]);
  });
});

describe("writeDraftChanges and draftHolds", () => {
  async function edited() {
    const original = draftFixture();
    const result = expectOk(await apply(original, [
      { op: "setStint", index: 0, endLap: 12 },
      { op: "setStint", index: 1, startFuel: 40 },
      { op: "setWeather", weather: "wet" },
      { op: "setNotes", notes: "box lap 12" },
      { op: "setGeneration", generation: { fuelCapacity: 60, fuelReserve: 2, energyReserveFraction: 0 }, regenerate: false },
    ]));
    return { original, result };
  }

  test("'to' reproduces the edited draft and 'from' restores the original", async () => {
    const { original, result } = await edited();
    expect(writeDraftChanges(original, result.changes, "to")).toEqual(result.draft);
    expect(writeDraftChanges(result.draft, result.changes, "from")).toEqual(original);
  });

  test("draftHolds flips between the sides", async () => {
    const { original, result } = await edited();
    expect(draftHolds(original, result.changes, "from")).toBe(true);
    expect(draftHolds(original, result.changes, "to")).toBe(false);
    expect(draftHolds(result.draft, result.changes, "to")).toBe(true);
    expect(draftHolds(result.draft, result.changes, "from")).toBe(false);
  });

  test("a later user edit to a changed field breaks 'to' and undo leaves unrelated edits alone", async () => {
    const { result } = await edited();
    const userEdited = { ...result.draft, notes: "my own note", name: "Renamed" };
    expect(draftHolds(userEdited, result.changes, "to")).toBe(false);
    const undone = writeDraftChanges(userEdited, result.changes, "from");
    expect(undone.name).toBe("Renamed");
    expect(undone.stints[0]!.endLap).toBe(10);
  });
});

describe("draftChanges helper agreement", () => {
  test("no ops produce no changes", () => {
    expect(draftChanges(draftFixture(), draftFixture())).toEqual([]);
  });
});

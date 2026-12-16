import { describe, expect, test } from "bun:test";
import { chooseBasisLaps, lapSetHash, type BasisLap, type BasisSelection } from "@raceiq/backend-core/racing-line/build";

function lap(id: number, lapTime: number, extra: Partial<BasisLap> = {}): BasisLap {
  return { id, lapTime, isValid: true, classification: "pace", ...extra };
}

function ids(selection: BasisSelection): number[] {
  return selection.laps.map((entry) => entry.id);
}

describe("racing line basis selection", () => {
  test("evicts laps slower than 7% over the clean reference and ignores them in the hash", () => {
    const fastest = lap(1, 100);
    const withinCutoff = lap(2, 106);
    const tooSlow = lap(3, 108);
    const withoutTooSlow = chooseBasisLaps([fastest, withinCutoff], null);
    const withTooSlow = chooseBasisLaps([fastest, withinCutoff, tooSlow], null);

    expect(withoutTooSlow.scope).toBe("car");
    expect(ids(withoutTooSlow)).toEqual([1, 2]);
    expect(ids(withTooSlow)).toEqual([1, 2]);
    expect(lapSetHash(withTooSlow.laps, withTooSlow.scope)).toBe(lapSetHash(withoutTooSlow.laps, withoutTooSlow.scope));
  });

  test("uses the fastest clean lap as reference when a track-limits lap is faster", () => {
    const trackLimits = lap(1, 100, { isValid: false, invalidReason: "track limits" });
    const cleanReference = lap(2, 101);
    const insideCleanCutoff = lap(3, 106);
    const outsideCleanCutoff = lap(4, 109);
    const selection = chooseBasisLaps([trackLimits, cleanReference, insideCleanCutoff, outsideCleanCutoff], null);

    expect(ids(selection)).toEqual([1, 2, 3]);
  });

  test("ignores a clean lap as reference when it is off the pace of the track-limits laps", () => {
    const selection = chooseBasisLaps([
      lap(1, 100, { isValid: false, invalidReason: "track limits" }),
      lap(2, 105, { isValid: false, invalidReason: "track limits" }),
      lap(3, 120),
      lap(4, 126, { isValid: false, invalidReason: "track limits" }),
    ], null);

    expect(ids(selection)).toEqual([1, 2]);
  });

  test("uses the fastest eligible lap as reference when every lap is a track-limits lap", () => {
    const fastest = lap(1, 100, { isValid: false, invalidReason: "track limits" });
    const withinCutoff = lap(2, 106, { isValid: false, invalidReason: "track limits" });
    const tooSlow = lap(3, 108, { isValid: false, invalidReason: "track limits" });
    const selection = chooseBasisLaps([fastest, withinCutoff, tooSlow], null);

    expect(selection.scope).toBe("car");
    expect(ids(selection)).toEqual([1, 2]);
  });

  test("selects the assigned tune when two laps survive its pace cutoff", () => {
    const selection = chooseBasisLaps([
      lap(1, 100, { tuneId: 5 }),
      lap(2, 101, { tuneId: 7 }),
      lap(3, 102, { tuneId: 7 }),
      lap(4, 103, { tuneId: 5 }),
    ], 7);

    expect(selection.scope).toBe("tune");
    expect(ids(selection)).toEqual([2, 3]);
  });

  test("falls through to setup when fewer than two tune laps survive", () => {
    const selection = chooseBasisLaps([
      lap(1, 100, { tuneId: 7, carSetup: "setup-a" }),
      lap(2, 101, { tuneId: 5, carSetup: "setup-a" }),
      lap(3, 102, { tuneId: 5 }),
    ], 7);

    expect(selection.scope).toBe("setup");
    expect(ids(selection)).toEqual([1, 2]);
  });

  test("falls through to car when neither tune nor setup keeps two laps", () => {
    const selection = chooseBasisLaps([
      lap(1, 100, { tuneId: 7 }),
      lap(2, 108, { tuneId: 7 }),
      lap(3, 101, { tuneId: 5 }),
      lap(4, 102, { tuneId: 5, carSetup: "setup-a" }),
    ], 7);

    expect(selection.scope).toBe("car");
    expect(ids(selection)).toEqual([1, 3, 4]);
  });

  test("uses only the most recent setup carried by an eligible lap", () => {
    const selection = chooseBasisLaps([
      lap(1, 100, { carSetup: "setup-a" }),
      lap(2, 100.5, { carSetup: "setup-b" }),
      lap(3, 103, { carSetup: "setup-a" }),
      lap(4, 100.2),
    ], null);

    expect(selection.scope).toBe("setup");
    expect(ids(selection)).toEqual([1, 3]);
  });

  test("returns a single survivor in car scope for downstream too-few-laps handling", () => {
    const selection = chooseBasisLaps([lap(1, 100), lap(2, 108)], null);

    expect(selection.scope).toBe("car");
    expect(ids(selection)).toEqual([1]);
  });

  test("keeps the ten fastest survivors after filtering", () => {
    const laps = Array.from({ length: 12 }, (_, index) => lap(index + 1, 100 + index * 0.01));
    const selection = chooseBasisLaps([...laps].reverse(), null);

    expect(selection.scope).toBe("car");
    expect(selection.laps).toHaveLength(10);
    expect(ids(selection)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  test("changes lapSetHash with scope and is order-independent", () => {
    const laps = [lap(1, 100), lap(2, 101)];
    const carHash = lapSetHash(laps, "car");

    expect(lapSetHash(laps, "setup")).not.toBe(carHash);
    expect(lapSetHash(laps, "tune")).not.toBe(carHash);
    expect(lapSetHash([...laps].reverse(), "car")).toBe(carHash);
  });
});

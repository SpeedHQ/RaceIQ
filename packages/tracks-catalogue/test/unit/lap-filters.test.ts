import { describe, expect, test } from "bun:test";
import type { TrackLap } from "../../contracts/laps";
import { classOptionsOf, lapMatchesFilters, sessionLapCountsOf, tyreOptionsOf, type LapFilters } from "../../ui/track/detail/TrackLaps";

function lap(lapId: number, sessionId: number | null, extra: Partial<TrackLap> = {}): TrackLap {
  return {
    processing: { state: "ready", stage: null, error: null }, lapId, lapNumber: lapId, lapTime: 90, carId: "1", carName: "Car", carClass: "A", pi: 0,
    sessionId, classification: null, ...extra,
  };
}

const noFilters: LapFilters = { selectedCars: new Set(), selectedDivision: null, selectedClass: null, selectedTyre: null, sessionType: null };
const matching = (laps: TrackLap[], filters: Partial<LapFilters>) => {
  const counts = sessionLapCountsOf(laps);
  return laps.filter((candidate) => lapMatchesFilters(candidate, { ...noFilters, ...filters }, counts)).map((candidate) => candidate.lapId);
};

describe("lapMatchesFilters", () => {
  const laps = [
    lap(1, 1, { carId: "1", carClass: "A", tyreCompound: "soft", division: "pro" }),
    lap(2, 1, { carId: "2", carClass: "S", tyreCompound: "medium" }),
    lap(3, 2, { carId: "2", carClass: "S", tyreCompound: null }),
  ];

  test("passes every lap without filters", () => {
    expect(matching(laps, {})).toEqual([1, 2, 3]);
  });

  test("filters by selected cars, class and division", () => {
    expect(matching(laps, { selectedCars: new Set(["2"]) })).toEqual([2, 3]);
    expect(matching(laps, { selectedCars: new Set(["1", "2"]) })).toEqual([1, 2, 3]);
    expect(matching(laps, { selectedClass: "S" })).toEqual([2, 3]);
    expect(matching(laps, { selectedDivision: "pro" })).toEqual([1]);
  });

  test("filters by tyre, with laps that recorded no compound under the empty selection", () => {
    expect(matching(laps, { selectedTyre: "medium" })).toEqual([2]);
    expect(matching(laps, { selectedTyre: "" })).toEqual([3]);
  });

  test("splits race and qualifying laps by how many laps their session recorded", () => {
    expect(matching(laps, { sessionType: "race" })).toEqual([1, 2]);
    expect(matching(laps, { sessionType: "quali" })).toEqual([3]);
  });

  test("combines filters", () => {
    expect(matching(laps, { selectedCars: new Set(["2"]), selectedTyre: "medium" })).toEqual([2]);
    expect(matching(laps, { selectedCars: new Set(["1"]), selectedClass: "S" })).toEqual([]);
  });
});

describe("filter options", () => {
  test("offers no tyre filter when no lap has a compound, otherwise every compound plus the unknown one", () => {
    expect(tyreOptionsOf([lap(1, 1), lap(2, 1)])).toEqual([]);
    expect(tyreOptionsOf([lap(1, 1, { tyreCompound: "soft" }), lap(2, 1, { tyreCompound: null }), lap(3, 1, { tyreCompound: "medium" })])).toEqual(["", "medium", "soft"]);
  });

  test("orders classes by their highest performance index", () => {
    expect(classOptionsOf([lap(1, 1, { carClass: "A", pi: 600 }), lap(2, 1, { carClass: "S", pi: 760 }), lap(3, 1, { carClass: "A", pi: 690 }), lap(4, 1, { carClass: "", pi: 900 })])).toEqual(["S", "A"]);
  });
});

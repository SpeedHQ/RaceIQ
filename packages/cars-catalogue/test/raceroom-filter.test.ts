import { expect, test } from "bun:test";
import { filterCatalogCars } from "../ui/iracing/IRacingCars";
const cars = [
  { id: "2", name: "Z model", category: "Class A / Class B", classes: ["Class A", "Class B"], searchTerms: "Manufacturer", path: "", imageUrl: "" },
  { id: "1", name: "A model", category: "Class A", classes: ["Class A"], path: "", imageUrl: "" },
];
test("RaceRoom search, class membership and alphabetical sorting", () => {
  expect(filterCatalogCars(cars, "", "Class B", undefined, "raceroom").map(c => c.id)).toEqual(["2"]);
  expect(filterCatalogCars(cars, "manufacturer", null, undefined, "raceroom").map(c => c.id)).toEqual(["2"]);
  expect(filterCatalogCars(cars, "", null, undefined, "raceroom").map(c => c.id)).toEqual(["1", "2"]);
});
test("AMS2 and iRacing retain existing category equality filtering", () => {
  for (const gameId of ["ams2", "iracing"] as const) {
    expect(filterCatalogCars(cars, "", "Class B", undefined, gameId)).toEqual([]);
    expect(filterCatalogCars(cars, "", "Class A / Class B", undefined, gameId).map(c => c.id)).toEqual(["2"]);
  }
});

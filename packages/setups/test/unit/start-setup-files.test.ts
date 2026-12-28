import { describe, expect, test } from "bun:test";
import { filesForTrack, findCar, wasRenamed } from "../../ui/tunes/start/matching";
import { readSetupFile } from "../../ui/tunes/start/setup-file";
import { startFiles } from "../support/experiment-start";

const { cars, trackOptions } = startFiles;
const saved = (carModel: string, trackName: string, fileName: string, day: number) => ({ carModel, trackName, fileName, absolutePath: fileName, modifiedAt: `2026-01-0${day}T00:00:00Z` });

test("a layout offers its car's files newest first, and marks a folder other layouts write to", () => {
  const files = [
    saved("Formula One", "Brands Hatch", "old", 1), saved("ks_f1", "brands_hatch", "new", 3), saved("Formula One", "Brands Hatch Indy", "own folder", 2),
    saved("Formula One", "Brands Hatch GP", "other layout", 4), saved("Mustang GT3", "Brands Hatch", "other car", 5), saved("Formula One", "Monza", "elsewhere", 6),
  ];
  const offered = (track: number) => filesForTrack(files, cars[0]!, trackOptions[track]!, trackOptions).map(({ fileName, shared }) => [fileName, shared]);
  expect(offered(0)).toEqual([["new", true], ["own folder", false], ["old", true]]);
  expect(offered(2)).toEqual([["elsewhere", false]]);
});

test("a car is found by id, folder or name, and a copy under a new name is recognised", () => {
  expect(["mustang", "KS Mustang", "mustang-gt3"].map((key) => findCar(cars, key)?.carId)).toEqual(["mustang", "mustang", "mustang"]);
  expect([findCar(cars, null), findCar(cars, "gt3")]).toEqual([undefined, undefined]);
  expect([wasRenamed({ placed: true, fileName: "Quali (2).json" }), wasRenamed({ placed: true, fileName: "Quali.json" }), wasRenamed({ placed: false, fileName: "Quali (2).json" })]).toEqual([true, false, false]);
});

describe("reading a dropped setup file", () => {
  const inspected = { carName: null, carModel: "ks_f1" } as Awaited<ReturnType<Parameters<typeof readSetupFile>[2]>>;
  const evo = (name: string, inspect = async () => inspected) => readSetupFile("ac-evo", new File([new Uint8Array([1, 255, 0])], name), inspect);

  test("AC EVO sends the bytes and names the car the file is for", async () => {
    expect(await evo("race.carsetup")).toEqual({ payload: { fileName: "race.carsetup", contentBase64: "Af8A" }, carKey: "ks_f1" });
  });

  test("a file of another game or a damaged one says why", async () => {
    await expect(evo("acc.json")).rejects.toThrow(".carsetup");
    await expect(evo("broken.carsetup", async () => { throw new Error("bad file"); })).rejects.toThrow("Couldn't read that .carsetup file.");
    for (const content of ["not json", "{}"]) await expect(readSetupFile("acc", new File([content], "race.json"), async () => inspected)).rejects.toThrow();
  });
});

import { describe, expect, test } from "bun:test";
import { isValidLmuFilename, readLmuSetupUpload, withSvmExtension } from "../../ui/lmu/lmu-setup-file";
import { lmuCar, lmuFixture } from "../support/lmu-setup-api";

describe("LMU setup file names", () => {
  test("a name gets the extension only when it has none", () => {
    expect(["race", "race.svm", "race.txt"].map(withSvmExtension)).toEqual(["race.svm", "race.svm", "race.txt"]);
  });

  test("names Windows or LMU cannot store are refused", () => {
    expect(["race", "race.svm", "Quali v2.SVM"].filter((name) => !isValidLmuFilename(name))).toEqual([]);
    const refused = ["", " race", "race ", "race.", "a/b", "a\\b", "a:b", "race.txt", "NUL", "con.svm", "a\u0007b", "x".repeat(157)];
    expect(refused.filter(isValidLmuFilename)).toEqual([]);
    expect(isValidLmuFilename("x".repeat(156))).toBe(true);
  });
});

test("an upload must be a readable .svm file", async () => {
  expect((await readLmuSetupUpload(new File([lmuFixture], "Race.SVM"))).document.carId).toBe(lmuCar.carId);
  await expect(readLmuSetupUpload(new File([lmuFixture], "race.json"))).rejects.toThrow();
  await expect(readLmuSetupUpload(new File(["not a setup"], "race.svm"))).rejects.toThrow();
  await expect(readLmuSetupUpload(new File([new Uint8Array(1024 * 1024 + 1)], "race.svm"))).rejects.toThrow();
});

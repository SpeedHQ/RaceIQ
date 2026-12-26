import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSetupFiles } from "../../server/tunes/setup-folder";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("lists only the format each game can load", () => {
  root = mkdtempSync(join(tmpdir(), "raceiq-setups-"));
  const folder = join(root, "Audi R8 LMS GT3 Evo II", "Brands Hatch");
  mkdirSync(folder, { recursive: true });
  for (const name of ["stray-v1.1.json", "Default.CARSETUP", "notes.txt"]) writeFileSync(join(folder, name), "null");

  expect(listSetupFiles("ac-evo", root).map((file) => file.fileName)).toEqual(["Default.CARSETUP"]);
  expect(listSetupFiles("acc", root).map((file) => file.fileName)).toEqual(["stray-v1.1.json"]);
});

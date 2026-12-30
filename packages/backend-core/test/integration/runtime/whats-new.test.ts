import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWhatsNew } from "@raceiq/backend-core/runtime/update/whats-new";

let dir: string;
let file: string;
let requested: (string | null)[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "raceiq-whats-new-"));
  file = join(dir, ".last-version");
  requested = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const NOTES = [{ version: "2.0.0", notes: "- New", date: "" }];
function launch(setupComplete = true, version = "2.0.0", offline = false) {
  const whatsNew = createWhatsNew({
    file, version,
    fetchNotes: async (previous) => {
      requested.push(previous);
      if (offline) throw new Error("offline");
      return NOTES;
    },
  });
  whatsNew.start(setupComplete);
  return whatsNew;
}

test("notes return after an update until they are closed, then never again", async () => {
  writeFileSync(file, "1.0.0");
  expect(await launch().releases()).toEqual(NOTES);
  const second = launch();
  expect(await second.releases()).toEqual(NOTES);
  second.dismiss();
  expect(await second.releases()).toEqual([]);
  expect(await launch().releases()).toEqual([]);
  expect(requested).toEqual(["1.0.0", "1.0.0"]);
});

test("an update from a version without a record shows notes, a new install does not", async () => {
  expect(await launch(true).releases()).toEqual(NOTES);
  expect(await launch(false).releases()).toEqual([]);
  expect(await launch(true).releases()).toEqual([]);
});

test("going back to an older version shows nothing", async () => {
  writeFileSync(file, "3.0.0");
  expect(await launch().releases()).toEqual([]);
});

test("an unreadable or unwritable record does not stop startup", async () => {
  mkdirSync(file);
  const unreadable = launch();
  expect(await unreadable.releases()).toEqual([]);
  expect(() => unreadable.dismiss()).not.toThrow();
  rmSync(file, { recursive: true });
  file = join(dir, "missing", ".last-version");
  expect(await launch(false).releases()).toEqual([]);
});

test("notes that could not load are offered again at the next start", async () => {
  writeFileSync(file, "1.0.0");
  expect(await launch(true, "2.0.0", true).releases()).toEqual([]);
  expect(await launch().releases()).toEqual(NOTES);
});

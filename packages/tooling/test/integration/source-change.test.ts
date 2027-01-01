import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSourceChange } from "../../dev/source-change";

test("the desktop app restarts for edited, added and deleted files, not for files that were only read", () => {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-source-change-"));
  try {
    const file = join(directory, "main.rs");
    writeFileSync(file, "");
    const edited = new Date("2026-01-01T12:00:00Z");
    const read = new Date("2026-01-01T14:00:00Z");
    utimesSync(file, read, edited);
    const beforeEdit = edited.getTime() - 1000;
    const afterEdit = edited.getTime() + 1000;

    expect(isSourceChange("change", file, afterEdit)).toBe(false);
    expect(isSourceChange("change", file, beforeEdit)).toBe(true);
    expect(isSourceChange("rename", file, afterEdit)).toBe(true);
    expect(isSourceChange("change", join(directory, "deleted.rs"), afterEdit)).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

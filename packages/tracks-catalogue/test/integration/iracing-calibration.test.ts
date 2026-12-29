import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { persistIRacingCalibration, readPersistedIRacingCalibration } from "../../server/iracing-calibration";
import { calibration, geometryHash } from "../support/iracing-calibration";

test("calibration persists across reload and competing publication cannot replace first artifact", () => {
  const directory = mkdtempSync(join(tmpdir(), "iracing-calibration-"));
  try {
    const saved = persistIRacingCalibration("123", calibration, 3, directory);
    expect(saved).toEqual(calibration);
    expect(readPersistedIRacingCalibration("123", geometryHash, 3, directory)).toEqual(calibration);
    const replacement = { ...calibration, referenceLapId: 32, alignment: { ...calibration.alignment, tx: 50 } };
    expect(persistIRacingCalibration("123", replacement, 3, directory)).toEqual(calibration);
    expect(readPersistedIRacingCalibration("123", geometryHash, 3, directory)).toEqual(calibration);
    const path = join(directory, "iracing-calibrations", `123-${geometryHash}.json`);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(calibration);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("invalid cache and failed persistence never return an in-memory calibration", () => {
  const directory = mkdtempSync(join(tmpdir(), "iracing-calibration-failure-"));
  try {
    const cacheDirectory = join(directory, "iracing-calibrations");
    const cachePath = join(cacheDirectory, `123-${geometryHash}.json`);
    const cached = persistIRacingCalibration("123", calibration, 3, directory);
    expect(cached).toEqual(calibration);
    writeFileSync(cachePath, "{\"unexpected\":true}");
    expect(readPersistedIRacingCalibration("123", geometryHash, 3, directory)).toBeNull();
    const blocked = join(directory, "blocked");
    writeFileSync(blocked, "not a directory");
    expect(persistIRacingCalibration("123", calibration, 3, blocked)).toBeNull();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

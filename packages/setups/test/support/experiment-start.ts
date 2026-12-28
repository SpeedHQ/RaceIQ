import type { Experiment, ExperimentVersion } from "../../contracts";
import type { StartSetupFiles } from "../../contracts/start";

export const startFiles: StartSetupFiles = {
  baseDir: "C:\\Setups",
  expectedDir: "C:\\Setups",
  files: [],
  cars: [{ model: "ks_f1", name: "Formula One", carId: "f1" }, { model: "ks_mustang", name: "Mustang GT3", carId: "mustang" }],
  trackOptions: [
    { trackId: "indy", folder: "Brands Hatch", name: "Brands Hatch Indy" },
    { trackId: "gp", folder: "Brands Hatch", name: "Brands Hatch GP" },
    { trackId: "monza", folder: "Monza", name: "Monza" },
  ],
};

export const experiment = (extra: Partial<Experiment> = {}): Experiment => ({
  id: 5, seq: 1, gameId: "ac-evo", name: "Front end", carId: "f1", trackId: "indy", carName: "Formula One", trackName: "Brands Hatch", baseSetupPath: null,
  status: "active", notes: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", headVersionId: 31, focus: "car", ...extra,
});

export const version = (extra: Partial<ExperimentVersion> = {}): ExperimentVersion => ({
  id: 31, experimentId: 5, version: 1, label: "v1", setupPath: "C:\\Setups\\Formula One\\Brands Hatch\\Quali.carsetup", parentVersionId: null, appliedChanges: null,
  driverComment: null, notes: null, engine: null, setupSnapshot: null, kind: "setup", status: "active", createdAt: "2026-01-01T00:00:00Z", lapCount: 0, bestLapMs: null, setupSha256: "abc", ...extra,
});

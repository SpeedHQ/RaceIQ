import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Side-effect module: must be the first import of the fixture so storage
// isolation is in place before any application module initializes.
export const directory = process.env.DATA_DIR ?? await mkdtemp(join(tmpdir(), "raceiq-lmu-shutdown-"));
process.env.DATA_DIR = directory;
process.env.NODE_ENV = "production";
process.env.RACEIQ_TEST_MODE = "0";
process.env.RACEIQ_E2E = "1";
process.chdir(directory);

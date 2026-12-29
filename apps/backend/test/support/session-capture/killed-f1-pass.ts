import { writeSync } from "node:fs";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerRaceStrategyFeature, runF1RecordingPass } from "@raceiq/race-strategy-core/server";
import { initServerGameAdapters } from "../../../src/games/init";

/** Runs the pass and ends this process without any cleanup when it reaches the given step. */
initGameAdapters();
initServerGameAdapters();
registerRaceStrategyFeature();
registerDriverProfileLapNotifier(() => {});
const [, , fatalStep] = process.argv;
await runF1RecordingPass({
  settleMs: 0,
  onStep: (step) => {
    if (step !== fatalStep) return;
    writeSync(1, `reached ${step}`);
    process.kill(process.pid, "SIGKILL");
  },
});
throw new Error(`The pass never reached ${fatalStep}`);

import { writeSync } from "node:fs";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { rebuildLapFiles } from "@raceiq/backend-core/session-capture/recording-pass";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerRaceStrategyFeature, runF1RecordingPass } from "@raceiq/race-strategy-core/server";
import { initServerGameAdapters } from "../../../src/games/init";

/**
 * Runs the pass, or cuts new lap files for the given session, and ends this process without any cleanup when it
 * reaches the given step.
 */
initGameAdapters();
initServerGameAdapters();
registerRaceStrategyFeature();
registerDriverProfileLapNotifier(() => {});
const [, , fatalStep, rebuiltSession] = process.argv;
const onStep = (step: string): void => {
  if (step !== fatalStep) return;
  writeSync(1, `reached ${step}`);
  process.kill(process.pid, "SIGKILL");
};
if (rebuiltSession) await rebuildLapFiles(Number(rebuiltSession), onStep);
else await runF1RecordingPass({ settleMs: 0, onStep });
throw new Error(`The pass never reached ${fatalStep}`);

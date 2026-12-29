import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { drainSessionRecorderWrites } from "@raceiq/backend-core/telemetry/live-pipeline";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { installScaledReplayClock } from "@raceiq/test-support/recordings/scaled-replay-clock";

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-eifel-restart-2026-12-12/fixture.json";
const FRAME_STRIDE = 3;

/**
 * Records a real AC EVO 0.10.1 Eifel Free Roam capture (`ac-evo-eifel-restart-2026-12-12` fixture, restored to the git-ignored
 * `artifacts/.raw`) through the live pipeline. The replay keeps every 3rd frame: an attempt the driver ends with Restart
 * Activity while paused, then the restarted run, finished with three car resets.
 */
export async function recordEifelVisit(): Promise<void> {
  registerDriverProfileLapNotifier(() => {});
  const rawDump = await materializeRawFixture(FIXTURE);
  const memoryReader = new ReplayedKunosMemoryReader(readKunosFrames("ac-evo", rawDump).filter((_, index) => index % FRAME_STRIDE === 0));
  const source = new AcEvoSharedMemoryReader({ ports: backendGameHostPorts, memoryReader, enableMetrics: false });
  const restoreClock = installScaledReplayClock();
  try {
    source.start();
    await memoryReader.exhausted;
  } finally {
    await source.stop();
    restoreClock();
  }
  await drainSessionRecorderWrites();
  await backendGameHostPorts.ingest.finalizeActiveSession("ac-evo");
}

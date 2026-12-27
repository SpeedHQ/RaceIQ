import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { flushSessionRecorder, flushStaleSession, isSessionActive } from "@raceiq/backend-core/telemetry/live-pipeline";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { latestSessionId, startLiveWorkerHarness } from "../../support/runtime/live-worker-harness";
import { replayFrames } from "../../support/runtime/live-worker-replay";

const SILENCE_THAT_ENDS_A_SESSION_MS = 10_000;

let harness: Awaited<ReturnType<typeof startLiveWorkerHarness>>;
let clockAdvancedMs = 0;
const clocks: { mockRestore(): void }[] = [];

beforeAll(async () => {
  harness = await startLiveWorkerHarness("ac-evo");
  for (const clock of [performance, Date]) {
    const now = clock.now.bind(clock);
    clocks.push(spyOn(clock, "now").mockImplementation(() => now() + clockAdvancedMs));
  }
});
afterAll(() => {
  for (const clock of clocks) clock.mockRestore();
  harness.close();
});

test("a session goes on after the database held it up for longer than the silence that ends it", async () => {
  const since = await latestSessionId();
  const frames = replayFrames({ stride: 20, from: 200, to: 1_000 });
  let processed = 0;
  const { ingest } = backendGameHostPorts;
  const ports = {
    ...backendGameHostPorts,
    ingest: {
      ...ingest,
      async processPacket(...packet: Parameters<typeof ingest.processPacket>) {
        await ingest.processPacket(...packet);
        processed++;
      },
    },
  };
  const memoryReader = new ReplayedKunosMemoryReader(frames);
  const reader = new AcEvoSharedMemoryReader({ ports, memoryReader });
  const holding = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = withDatabaseWrite(() => {
    holding.resolve();
    return release.promise;
  });
  try {
    await holding.promise;
    reader.start();
    await memoryReader.exhausted;
    expect(processed).toBe(0);
    clockAdvancedMs += SILENCE_THAT_ENDS_A_SESSION_MS + 2_000;
    const staleCheck = flushStaleSession();
    release.resolve();
    await staleCheck;
    await harness.until(() => processed === frames.length);
    await flushStaleSession();
    expect(isSessionActive()).toBe(true);

    clockAdvancedMs += SILENCE_THAT_ENDS_A_SESSION_MS;
    await flushStaleSession();
    expect(isSessionActive()).toBe(false);
  } finally {
    release.resolve();
    await held;
    await reader.stop();
    await flushSessionRecorder();
  }
  const recorded = await harness.recordedSince(since);
  expect(recorded.map(({ packets }) => packets.length)).toEqual([frames.length]);
}, 60_000);

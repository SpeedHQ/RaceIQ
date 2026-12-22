// Usage: bun apps/backend/test/benchmarks/race-engineer-trigger-catalog.bench.ts [--runs 5] [--passes 20]
// Run each checkout's own copy to compare checkouts. Times RaceEventDetector.detect (producer) and LiveEngineerVoiceEngine.consume of the same batches (Race Engineer policy).
import { resolve } from "node:path";
import { ENGINEER_REPLAY_PRESETS } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import type { RaceEventBatchV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { createLiveEngineerReplayRoutes } from "@raceiq/live-engineer/server";
import { readRecordedTelemetry } from "../../src/session-capture/replay-packets";
import { initServerGameAdapters } from "../../src/games/init";
import { pullFixturesFor } from "@raceiq/test-support/data/pull-fixtures-for";

await pullFixturesFor(import.meta.path);

const args = process.argv.slice(2);
const flag = (name: string, fallback: string): string => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1]! : fallback;
};
const root = resolve(import.meta.dir, "../../../..");
const runs = Number(flag("runs", "5"));
const passes = Number(flag("passes", "20"));
process.env.RACEIQ_APP_ROOT = root;
initServerGameAdapters();

type DetectArgs = Parameters<InstanceType<typeof RaceEventDetector>["detect"]>;
const captured = new Map<string, DetectArgs[]>();
const capturedBatches = new Map<string, RaceEventBatchV1[]>();
const originalDetect = RaceEventDetector.prototype.detect;
let sink: DetectArgs[] = [];
let batchSink: RaceEventBatchV1[] = [];
RaceEventDetector.prototype.detect = function (...callArgs: DetectArgs) {
  sink.push(callArgs);
  const batch = originalDetect.apply(this, callArgs);
  batchSink.push(batch);
  return batch;
};

const routes = createLiveEngineerReplayRoutes({
  readRecording: readRecordedTelemetry,
  loadSession: () => Promise.reject(new Error("not used")),
});
for (const preset of ENGINEER_REPLAY_PRESETS) {
  sink = [];
  batchSink = [];
  const query = new URLSearchParams({ gameId: preset.recordingGameId, scenario: preset.backendScenario });
  const response = await routes.request(`/api/dev/live-engineer/session-replay?${query}`);
  if (!response.ok) throw new Error(`${preset.id}: ${await response.text()}`);
  await response.arrayBuffer();
  captured.set(preset.id, sink);
  capturedBatches.set(preset.id, batchSink);
}
RaceEventDetector.prototype.detect = originalDetect;

interface Timing { total: number; perPreset: Map<string, number> }
const measure = (time: (id: string) => number): Timing => {
  const perPreset = new Map<string, number>();
  let total = 0;
  for (const preset of ENGINEER_REPLAY_PRESETS) {
    const elapsed = time(preset.id);
    perPreset.set(preset.id, elapsed);
    total += elapsed;
  }
  return { total, perPreset };
};

const timeDetect = (id: string): number => {
  let elapsed = 0;
  for (let pass = 0; pass < passes; pass += 1) {
    const catalog = new RaceEventDetector({ allowUnsupportedGame: true });
    const start = performance.now();
    for (const callArgs of captured.get(id)!) catalog.detect(...callArgs);
    elapsed += performance.now() - start;
  }
  return elapsed;
};

const timePolicy = (id: string): number => {
  let elapsed = 0;
  for (let pass = 0; pass < passes; pass += 1) {
    const engine = new LiveEngineerVoiceEngine({ allowUnsupportedGame: true, emit: () => {} });
    const start = performance.now();
    for (const batch of capturedBatches.get(id)!) engine.consume(batch);
    elapsed += performance.now() - start;
  }
  return elapsed;
};

const bestOf = (time: (id: string) => number): Timing => {
  let best: Timing | null = null;
  for (let run = 0; run < runs; run += 1) {
    const result = measure(time);
    if (best === null || result.total < best.total) best = result;
  }
  return best!;
};

const detect = bestOf(timeDetect);
const policy = bestOf(timePolicy);
console.log(`root ${root} passes ${passes} runs ${runs} frames ${[...captured.values()].reduce((sum, calls) => sum + calls.length, 0)}`);
for (const [id, ms] of detect.perPreset) console.log(`${id}: detect ${ms.toFixed(1)} ms, policy ${policy.perPreset.get(id)!.toFixed(1)} ms (${captured.get(id)!.length} frames)`);
console.log(`best detect total: ${detect.total.toFixed(1)} ms`);
console.log(`best policy total: ${policy.total.toFixed(1)} ms`);
console.log(`best combined: ${(detect.total + policy.total).toFixed(1)} ms`);

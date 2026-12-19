// Usage: bun apps/backend/test/benchmarks/race-engineer-trigger-catalog.bench.ts [--runs 5] [--passes 20]
// Run each checkout's own copy to compare checkouts. Times only RaceEngineerTriggerCatalog.consume.
import { resolve } from "node:path";
import { ENGINEER_REPLAY_PRESETS } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { RaceEngineerTriggerCatalog } from "@raceiq/live-engineer-core/race-engineer-triggers/catalog";
import { createLiveEngineerReplayRoutes } from "@raceiq/live-engineer/server";
import { readRecordedTelemetry } from "../../src/session-capture/replay-packets";
import { initServerGameAdapters } from "../../src/games/init";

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

type ConsumeArgs = Parameters<InstanceType<typeof RaceEngineerTriggerCatalog>["consume"]>;
const captured = new Map<string, ConsumeArgs[]>();
const originalConsume = RaceEngineerTriggerCatalog.prototype.consume;
let sink: ConsumeArgs[] = [];
RaceEngineerTriggerCatalog.prototype.consume = function (...callArgs: ConsumeArgs) {
  sink.push(callArgs);
  return originalConsume.apply(this, callArgs);
};

const routes = createLiveEngineerReplayRoutes({
  readRecording: readRecordedTelemetry,
  loadSession: () => Promise.reject(new Error("not used")),
});
for (const preset of ENGINEER_REPLAY_PRESETS) {
  sink = [];
  const query = new URLSearchParams({ gameId: preset.recordingGameId, scenario: preset.backendScenario });
  const response = await routes.request(`/api/dev/live-engineer/session-replay?${query}`);
  if (!response.ok) throw new Error(`${preset.id}: ${await response.text()}`);
  await response.arrayBuffer();
  captured.set(preset.id, sink);
}
RaceEngineerTriggerCatalog.prototype.consume = originalConsume;

let best: { total: number; perPreset: Map<string, number> } | null = null;
for (let run = 0; run < runs; run += 1) {
  const perPreset = new Map<string, number>();
  let total = 0;
  for (const preset of ENGINEER_REPLAY_PRESETS) {
    const calls = captured.get(preset.id)!;
    let elapsed = 0;
    for (let pass = 0; pass < passes; pass += 1) {
      const catalog = new RaceEngineerTriggerCatalog({ allowUnsupportedGame: true });
      const start = performance.now();
      for (const callArgs of calls) catalog.consume(...callArgs);
      elapsed += performance.now() - start;
    }
    perPreset.set(preset.id, elapsed);
    total += elapsed;
  }
  console.log(`run ${run + 1}/${runs}: ${total.toFixed(1)} ms`);
  if (best === null || total < best.total) best = { total, perPreset };
}
console.log(`root ${root} passes ${passes} runs ${runs} frames ${[...captured.values()].reduce((sum, calls) => sum + calls.length, 0)}`);
for (const [id, ms] of best!.perPreset) console.log(`${id}: ${ms.toFixed(1)} ms (${captured.get(id)!.length} frames)`);
console.log(`best total: ${best!.total.toFixed(1)} ms`);

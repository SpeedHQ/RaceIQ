import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { initDb } from "@raceiq/db/init";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../src/games/init";
import { readRecordedTelemetry } from "../src/session-capture/replay-packets";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";

initGameAdapters();
initServerGameAdapters();
await initDb();

const dir = process.argv[2]!;
const manifest = JSON.parse(readFileSync(resolve(dir, "capture-manifest.json"), "utf8")) as { chunks: { path: string; firstOrdinal: number }[] };
const chunks = [...manifest.chunks].sort((a, b) => a.firstOrdinal - b.firstOrdinal);
const packets = chunks.flatMap((chunk) => readRecordedTelemetry("ac-evo", resolve(dir, chunk.path)).packets);
console.log(`packets=${packets.length}`);

const adapter = new RealDbAdapter({ notifyDriverProfile: false });
const pipeline = new LiveTelemetryPipeline(adapter, new NullWsAdapter(), {
  bypassPacketRateFilter: true,
  skipHistorySeeding: true,
  skipDevState: true,
  engineerEnabled: true,
});

let index = 0;
const started = performance.now();
let worst = { dt: 0, index: -1, lap: 0 };
for (const packet of packets) {
  const t0 = performance.now();
  await pipeline.processPacket(packet);
  const dt = performance.now() - t0;
  if (dt > 15) console.log(`packet ${index} t=${packet.TimestampMS} lap=${packet.LapNumber} processPacket ${dt.toFixed(1)}ms`);
  if (dt > worst.dt) worst = { dt, index, lap: packet.LapNumber ?? 0 };
  if (index % 50 === 0) await new Promise((r) => setImmediate(r));
  index++;
}
await new Promise((r) => setTimeout(r, 50));
console.log(`done ${((performance.now() - started) / 1000).toFixed(1)}s worst=${worst.dt.toFixed(1)}ms@${worst.index}/lap${worst.lap}`);
process.exit(0);

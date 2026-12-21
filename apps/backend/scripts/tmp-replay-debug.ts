import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../src/games/init";
import { readRecordedTelemetry } from "../src/session-capture/replay-packets";
import { runLiveEngineerSessionReplay } from "@raceiq/live-engineer-core/live-engineer-replay";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";

initGameAdapters();
initServerGameAdapters();

const dir = process.argv[2]!;
const filter = process.argv[3] ?? "gap-";
const manifest = JSON.parse(readFileSync(resolve(dir, "capture-manifest.json"), "utf8")) as {
  chunks: { path: string; firstOrdinal: number }[];
};
const chunks = [...manifest.chunks].sort((a, b) => a.firstOrdinal - b.firstOrdinal);
const packets = chunks.flatMap((chunk) => readRecordedTelemetry("ac-evo", resolve(dir, chunk.path)).packets);
const first = packets[0];
const boundary = resolveTrackBoundaryReference("ac-evo", first?.trackId);
const replay = runLiveEngineerSessionReplay({
  session: { id: 0, gameId: "ac-evo", trackId: first?.trackId, carId: first?.carId },
  laps: [],
  packets,
  trackCorridor: boundary.source === "track-data" ? boundary.corridor : null,
  sourceProfile: {
    gameId: "ac-evo",
    captureKind: "recording",
    limitations: [],
    retainedPrefix: true,
    nativeSessionInfo: false,
    sourceClockCaptured: true,
    segmentCount: 1,
    skippedMalformedFrames: 0,
    opponentSourceCapture: null,
  },
});
const startMs = Number(process.argv[4] ?? Number.NaN);
const endMs = Number(process.argv[5] ?? Number.NaN);
if (process.argv[6] === "summary") {
  const counts: Record<string, number> = {};
  for (const annotation of replay.annotations) {
    const key = `${annotation.stage}:${annotation.family}:${annotation.action}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  console.log(JSON.stringify(counts, null, 2));
  process.exit(0);
}
for (const annotation of replay.annotations) {
  if (annotation.stage !== "callout" && annotation.stage !== "voice-line") continue;
  if (annotation.stage === "callout" && annotation.action !== "race-engineer") continue;
  const payload = annotation.payload as { textKey?: string } | null;
  const label = `${JSON.stringify(annotation.payload ?? null)} ${payload?.textKey ?? ""} ${annotation.action ?? ""} ${annotation.renderedText ?? ""}`;
  if (filter !== "*" && !label.includes(filter)) continue;
  const frame = replay.frames[annotation.frameIndex]!;
  if (Number.isFinite(startMs) && frame.timelineMs < startMs) continue;
  if (Number.isFinite(endMs) && frame.timelineMs > endMs) continue;
  console.log(JSON.stringify({
    source: frame.sourceSequence,
    timelineMs: frame.timelineMs,
    stage: annotation.stage,
    action: annotation.action,
    textKey: payload?.textKey ?? null,
    payload: annotation.payload ?? null,
    renderedText: annotation.renderedText ?? null,
    segmentIds: annotation.segmentIds ?? null,
    lapNumber: frame.values["timing.lap-number"] ?? null,
    lap: frame.values["timing.lap-fraction"] ?? null,
    speed: frame.values["motion.speed"] ?? null,
    pit: frame.values["race.pit-status"] ?? null,
  }));
}

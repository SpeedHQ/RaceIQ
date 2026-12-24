import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../src/games/init";
import { readRecordedTelemetry } from "../src/session-capture/replay-packets";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { semanticFrameTimeMs } from "@raceiq/live-engineer-core/proximity-radar";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";

initGameAdapters();
initServerGameAdapters();

const dir = process.argv[2]!;
const focusFrom = Number(process.argv[3] ?? Number.NaN);
const focusTo = Number(process.argv[4] ?? Number.NaN);
const manifest = JSON.parse(readFileSync(resolve(dir, "capture-manifest.json"), "utf8")) as {
  chunks: { path: string; firstOrdinal: number }[];
};
const chunks = [...manifest.chunks].sort((a, b) => a.firstOrdinal - b.firstOrdinal);
const projector = new LiveTelemetryProjector();
const tracker = new GapTrendTracker();
const detector = new RaceEventDetector({ allowUnsupportedGame: true });
let corridorSet = false;
let previousAhead: string | null = null;
let previousBehind: string | null = null;
let lastPrintMs = Number.NEGATIVE_INFINITY;
let total = 0;
let emits = 0;
for (const chunk of chunks) {
  const recorded = readRecordedTelemetry("ac-evo", resolve(dir, chunk.path));
  console.log("chunk", chunk.path, "packets", recorded.packets.length);
  for (const packet of recorded.packets) {
    total += 1;
    if (!corridorSet && packet.trackId) {
      const boundary = resolveTrackBoundaryReference("ac-evo", String(packet.trackId));
      tracker.setTrackCorridor(boundary.source === "track-data" ? boundary.corridor : null);
      console.log("trackId", String(packet.trackId), "boundary", boundary.source);
      corridorSet = true;
    }
    const projection = projector.project({ packet, receivedAtMs: packet.TimestampMS });
    const frame = projection.radarFrame ?? projection.semanticFrame;
    const ms = semanticFrameTimeMs(frame);
    const trend = tracker.feed(frame, ms);
    if (!trend) continue;
    const read = (id: string): unknown => {
      const index = frame.ids.indexOf(id);
      const value = index < 0 ? undefined : frame.values[index];
      return value?.state === "ok" && value.freshness === "fresh" ? value.value : undefined;
    };
    if (projection.semanticFrame) {
      const batch = detector.detect(projection.semanticFrame, undefined, trend);
      for (const event of batch.events) {
        if (!event.eventKey.startsWith("gap-")) continue;
        const p = event.payload as { competitorIndex?: number | null; gapSeconds?: number; closingSPerS?: number | null; closingSPerLap?: number | null };
        console.log(JSON.stringify({
          event: event.eventKey,
          t: Math.round(ms),
          lap: read("timing.lap-fraction"),
          pit: read("race.pit-status"),
          speed: read("motion.speed"),
          car: p.competitorIndex ?? null,
          gap: p.gapSeconds ?? null,
          perS: p.closingSPerS ?? null,
          perLap: p.closingSPerLap ?? null,
        }));
      }
    }
    const aheadDir = trend.ahead ? `${trend.ahead.carId}:${trend.ahead.direction}:${trend.ahead.gapS.toFixed(2)}` : null;
    const behindDir = trend.behind ? `${trend.behind.carId}:${trend.behind.direction}:${trend.behind.gapS.toFixed(2)}` : null;
    const aheadKey = trend.ahead ? `${trend.ahead.carId}:${trend.ahead.direction}` : null;
    const behindKey = trend.behind ? `${trend.behind.carId}:${trend.behind.direction}` : null;
    const changed = aheadKey !== previousAhead || behindKey !== previousBehind;
    const nearCrossing = typeof read("timing.lap-fraction") === "number" && ((read("timing.lap-fraction") as number) < 0.03 || (read("timing.lap-fraction") as number) > 0.97);
    const pit = read("race.pit-status");
    const focus = Number.isFinite(focusFrom) && Number.isFinite(focusTo) && ms >= focusFrom && ms <= focusTo;
    if (focus && ms - lastPrintMs >= 250) {
      const carIndexes = read("race.competitor.car-index") as unknown[] | undefined;
      const xs = read("motion.competitor.position-x") as unknown[] | undefined;
      const zs = read("motion.competitor.position-z") as unknown[] | undefined;
      const pits = read("race.competitor.pit-status") as unknown[] | undefined;
      const connected = read("race.competitor.connected") as unknown[] | undefined;
      const playerCar = read("identity.player-car-index");
      const findRow = (id: string | null | undefined): number => carIndexes?.findIndex((v) => String(v) === id) ?? -1;
      const aheadId = trend.ahead?.carId;
      const behindId = trend.behind?.carId;
      const rowInfo = (id: string | null | undefined) => {
        const row = findRow(id);
        return row < 0 ? null : {
          row, index: carIndexes?.[row], x: xs?.[row], z: zs?.[row], pit: pits?.[row], connected: connected?.[row],
        };
      };
      const deriver = (tracker as unknown as { acEvoGaps: Record<string, unknown> }).acEvoGaps;
      const corridor = deriver.corridor as { fractionAt(x: number, z: number, maxDistM: number): number | null } | null;
      const aheadInfo = rowInfo(aheadId);
      const aheadX = aheadInfo?.x as number | undefined;
      const aheadZ = aheadInfo?.z as number | undefined;
      const gapDebug = aheadInfo && Number.isFinite(aheadX) && Number.isFinite(aheadZ) && corridor ? {
        aheadRow: aheadInfo.row,
        speed: (deriver.speed as number[])[aheadInfo.row],
        moved: (deriver.moved as number[])[aheadInfo.row],
        onTrack: (deriver.onTrack as number[])[aheadInfo.row],
        racing: (deriver.isOnRacingSurface as (row: number, x: number, z: number) => boolean)(aheadInfo.row, aheadX!, aheadZ!),
        fractions: [80, 40, 20, 10, 5, 3, 2, 1].map((d) => [d, corridor.fractionAt(aheadX!, aheadZ!, d)]),
      } : null;
      console.log(JSON.stringify({
        t: Math.round(ms), lap: read("timing.lap-fraction"), pit, speed: read("motion.speed"),
        ahead: aheadDir, behind: behindDir,
        aheadClosing: trend.ahead?.closingSPerS ?? null, behindClosing: trend.behind?.closingSPerS ?? null,
        player: rowInfo(String(playerCar)), aheadCar: rowInfo(aheadId), behindCar: rowInfo(behindId),
        gapAhead: read("timing.gap-ahead-ms"), gapBehind: read("timing.gap-behind-ms"),
        gapDebug,
        rows: carIndexes?.map((index, row) => ({ row, index, x: xs?.[row], z: zs?.[row] })),
      }));
      lastPrintMs = ms;
      previousAhead = aheadKey;
      previousBehind = behindKey;
      continue;
    }
    if (changed || (nearCrossing && ms - lastPrintMs > 500)) {
      if (changed && (aheadKey !== previousAhead || behindKey !== previousBehind)) emits += 1;
      console.log(JSON.stringify({
        t: Math.round(ms), lap: read("timing.lap-fraction"), pit, speed: read("motion.speed"),
        ahead: aheadDir, behind: behindDir,
        aheadClosing: trend.ahead?.closingSPerS ?? null, behindClosing: trend.behind?.closingSPerS ?? null,
      }));
      lastPrintMs = ms;
    } else if (changed || ms - lastPrintMs > 5000) {
      lastPrintMs = ms;
    }
    previousAhead = aheadKey;
    previousBehind = behindKey;
    if (emits > 400) break;
  }
  if (emits > 400) break;
}
console.log("total packets", total, "transitions", emits);

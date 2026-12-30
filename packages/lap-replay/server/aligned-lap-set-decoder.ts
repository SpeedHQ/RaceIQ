import { getGame } from "@raceiq/shared/games/registry";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { getLapSliceSource, readLapRange, type LapRangeResult } from "@raceiq/backend-core/db/lap-range-queries";
import { alignLapSet, findAlignmentWindows, prepareLapSetAlignmentIndex, windowStartsMeasured, type AlignmentLapInput, type AlignmentWindow, type LapSetAlignmentIndex } from "@raceiq/analysis-core/racing/laps/alignment/build";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { alignedLapSetToken, type AlignedLapSetInput, type AlignedLapSetResult } from "./lap-job-tokens";

type LoadedLap = LapRangeResult["lap"] & { telemetry: TelemetryPacket[]; firstPacketIndex?: number };

const encoder = new TextEncoder();

const failure = (status: 400 | 404, error: string): AlignedLapSetResult => ({ ok: false, status, error });

/** The part of a sliced lap that a zoomed request is computed from, or null when the lap has to be loaded whole. */
async function loadWindow(id: number, window: AlignmentWindow, index: LapSetAlignmentIndex, processing: ProcessingMetadata | undefined): Promise<LoadedLap | null> {
  if (!(await getLapSliceSource(id))) return null;
  const detail = await readLapRange(id, { axis: "time", start: window.clockStart, end: window.clockEnd }, processing);
  if (!detail || detail.lap.parseError || detail.facts.packetCount !== index.distancesByLapId.get(id)!.length) return null;
  let runStart = 0;
  for (const run of detail.runs) {
    const offset = window.firstPacketIndex - run.firstPacketIndex;
    if (offset >= 0 && offset + window.packetCount <= run.packetCount) {
      const telemetry = detail.packets.slice(runStart + offset, runStart + offset + window.packetCount);
      if (!windowStartsMeasured(index.factsByLapId.get(id)!, window, telemetry[0]!)) return null;
      return { ...detail.lap, telemetry, firstPacketIndex: window.firstPacketIndex };
    }
    runStart += run.packetCount;
  }
  return null;
}

async function loadLaps({ ids, step, start, end, processing, alignmentIndex }: AlignedLapSetInput): Promise<Map<number, LoadedLap>> {
  const processingByLapId = new Map(processing);
  const loaded = new Map<number, LoadedLap>();
  if (step === 0.1 && alignmentIndex) {
    const windows = findAlignmentWindows(alignmentIndex, { gridStepMeters: step, distanceRangeMeters: { start: start!, end: end! } });
    for (const id of ids) {
      const window = windows.get(id);
      const lap = window && (await loadWindow(id, window, alignmentIndex, processingByLapId.get(id)));
      if (lap) loaded.set(id, lap);
    }
  }
  const whole = ids.filter((id) => !loaded.has(id));
  if (whole.length > 0) for (const lap of await getLapsByIds(whole, { processingByLapId })) loaded.set(lap.id, lap);
  return loaded;
}

/** Align a lap set on a pool worker. The alignment index is built here only when the caller has none cached; it is returned for the caller's cache. */
export const alignedLapSetJob: WorkerJob<AlignedLapSetInput, AlignedLapSetResult> = {
  token: alignedLapSetToken,
  prepareLap: true,
  async run(input) {
    const { ids, step, start, end, alignmentIndex: cachedIndex, trackLengthMeters } = input;
    const byId = await loadLaps(input);
    for (const id of ids) if (!byId.has(id)) return failure(404, `Lap ${id} not found`);
    for (const id of ids) if (byId.get(id)!.telemetry.length === 0) return failure(400, `Lap ${id} has no telemetry data`);
    const first = byId.get(ids[0]!)!;
    if ([...byId.values()].some((lap) => lap.gameId !== first.gameId || lap.trackId !== first.trackId)) return failure(400, "Laps must belong to the same game and track");
    const inputs: AlignmentLapInput[] = ids.map((id) => {
      const lap = byId.get(id)!;
      const game = getGame(lap.gameId);
      return {
        lapId: lap.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, invalidReason: lap.invalidReason, telemetry: lap.telemetry, firstPacketIndex: lap.firstPacketIndex,
        sectorTimes: lap.sectorTimes ?? null,
        sectorStarts: (game.nativeSectors ? game.getNativeSectorLayout?.(lap.telemetry[0]!)?.starts : null) ?? null,
      };
    });
    const alignmentIndex = cachedIndex ?? prepareLapSetAlignmentIndex(inputs, { gridStepMeters: step, trackLengthMeters });
    const range = step === 0.1 ? { start: start!, end: end! } : undefined;
    const set = alignLapSet(inputs, { gridStepMeters: step, distanceRangeMeters: range, preparedIndex: alignmentIndex });
    const builtIndex = cachedIndex ? {} : { alignmentIndex };
    if (step === 0.1 && set.distanceEndMeters <= set.distanceStartMeters) return failure(400, "Detail range is outside aligned lap span");
    return { ok: true, body: encoder.encode(JSON.stringify(encodeAlignedLapSet(set))), ...builtIndex };
  },
  transfer: (result) => (result.ok ? [result.body.buffer as ArrayBuffer] : []),
};

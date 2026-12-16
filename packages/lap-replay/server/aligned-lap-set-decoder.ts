import { getGame } from "@raceiq/shared/games/registry";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { alignLapSet, prepareLapSetAlignmentIndex, type AlignmentLapInput, type LapSetAlignmentIndex } from "@raceiq/analysis-core/racing/laps/alignment/build";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { SceneDecoder } from "./scene-engine/scene-decoder";

export type AlignedLapSetInput = {
  ids: number[];
  step: 1 | 0.1;
  start?: number;
  end?: number;
  processing: [number, ProcessingMetadata][];
  alignmentIndex?: LapSetAlignmentIndex;
  trackLengthMeters?: number | null;
};

export type AlignedLapSetResult =
  | { ok: true; body: Uint8Array<ArrayBuffer>; alignmentIndex?: LapSetAlignmentIndex }
  | { ok: false; status: 400 | 404; error: string };

export const ALIGNED_LAP_SET_JOB = "aligned-lap-set";

const encoder = new TextEncoder();

const failure = (status: 400 | 404, error: string): AlignedLapSetResult => ({ ok: false, status, error });

/** Align a lap set on a decode worker. The alignment index is built here only when the caller has none cached; it is returned for the caller's cache. */
export const alignedLapSetDecoder: SceneDecoder<AlignedLapSetInput, AlignedLapSetResult> = {
  async decode({ ids, step, start, end, processing, alignmentIndex: cachedIndex, trackLengthMeters }) {
    const laps = await getLapsByIds(ids, { processingByLapId: new Map(processing) });
    const byId = new Map(laps.map((lap) => [lap.id, lap]));
    for (const id of ids) if (!byId.has(id)) return failure(404, `Lap ${id} not found`);
    for (const id of ids) if (byId.get(id)!.telemetry.length === 0) return failure(400, `Lap ${id} has no telemetry data`);
    const first = byId.get(ids[0]!)!;
    if (laps.some((lap) => lap.gameId !== first.gameId || lap.trackId !== first.trackId)) return failure(400, "Laps must belong to the same game and track");
    const inputs: AlignmentLapInput[] = ids.map((id) => {
      const lap = byId.get(id)!;
      const game = getGame(lap.gameId);
      return {
        lapId: lap.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, invalidReason: lap.invalidReason, telemetry: lap.telemetry,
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

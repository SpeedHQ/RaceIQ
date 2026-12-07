import { parseIRacingSessionInfo, parseIRacingTrackGeography } from "@raceiq/capture-formats/iracing/session-info";
import type { IRacingSessionSnapshot, IRacingSourceFrameV3 } from "@raceiq/capture-formats/iracing/source-frame";
import type { ImportedTelemetryRow, ImportedPacketWindow } from "@raceiq/backend-core/games/types";
import { IRacingIbtReader } from "./ibt-reader";
import { createIRacingParserState, normalizeIRacingFrame, primeIRacingFrameState } from "./normalizer";
import { isDrivingRecord, TIMING_ROLLOVER_SECONDS, type IbtImportPreview } from "./ibt-preview";
import type { IRacingSdkSnapshot } from "./sdk-reader";

export async function* iterateIbtSource(path: string, window?: ImportedPacketWindow, preview?: IbtImportPreview): AsyncGenerator<ImportedTelemetryRow> {
  const reader = new IRacingIbtReader(path);
  reader.start();
  try {
    const { recordCount, tickRate } = reader.metadata!;
    const readAt = (index: number) => { reader.seekRecord(index); return reader.readLatest()!; };
    let first = preview?.firstDrivingRecord ?? 0;
    let last = preview?.lastDrivingRecord ?? recordCount - 1;
    if (!preview) {
      while (first <= last && !isDrivingRecord(readAt(first).values)) {
        if ((++first & 255) === 0) await Bun.sleep(0);
      }
      while (last >= first && !isDrivingRecord(readAt(last).values)) {
        if ((--last & 255) === 0) await Bun.sleep(0);
      }
    }
    const start = first + (window?.offset ?? 0);
    const end = Math.min(recordCount, last + 1 + Math.ceil(tickRate * TIMING_ROLLOVER_SECONDS), start + (window?.count ?? Infinity));
    if (first > last || start >= end) return;
    const sessions = new Map<number, IRacingSessionSnapshot>();
    const state = createIRacingParserState();
    const frameFor = (snapshot: IRacingSdkSnapshot): IRacingSourceFrameV3 => {
      const num = snapshot.values.SessionNum;
      const sessionNum = typeof num === "number" && Number.isFinite(num) ? Math.trunc(num) : 0;
      let session = sessions.get(sessionNum);
      if (!session) { session = parseIRacingSessionInfo(snapshot.sessionInfo, sessionNum); sessions.set(sessionNum, session); }
      return { schemaVersion: 3, session, values: snapshot.values, sessionInfo: snapshot.sessionInfo, sessionInfoUpdate: snapshot.sessionInfoUpdate };
    };
    if (start > first) {
      let anchor = readAt(start);
      for (let index = start - 1; index >= first; index--) {
        const prior = readAt(index);
        if (prior.values.Lap !== anchor.values.Lap || prior.values.SessionNum !== anchor.values.SessionNum) {
          primeIRacingFrameState(frameFor(prior), state);
          break;
        }
        anchor = prior;
        if ((index & 255) === 0) await Bun.sleep(0);
      }
      primeIRacingFrameState(frameFor(anchor), state);
    }
    reader.seekRecord(start);
    let geography: Readonly<Record<string, number>> | undefined;
    for (let index = start; index < end; index++) {
      if (((index - start) & 255) === 0) await Bun.sleep(0);
      const frame = frameFor(reader.readLatest()!);
      const packet = normalizeIRacingFrame(frame, state);
      geography ??= parseIRacingTrackGeography(frame.sessionInfo);
      yield { packet, nativeValues: Object.assign(frame.values, geography) };
    }
  } finally {
    await reader.stop();
  }
}

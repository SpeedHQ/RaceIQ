import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { encodeMetaFrame, encodeSegmentBoundaryFrame, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { initServerGameAdapters } from "../../src/games/init";
import { detectCaptureLaps } from "@raceiq/backend-core/session-capture/capture-lap-detection";

initGameAdapters();
initServerGameAdapters();

// ACC Brands Hatch capture: this frame resets the lap clock at the end of lap 3,
// before the game reports the completed lap time.
const LAP_3_RESET_OFFSET = 63_967_244;

test("a segment boundary delivers a completed lap still waiting for its reported time", async () => {
  const source = gunzipSync(readFileSync(join(import.meta.dir, "../../../../packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz")));
  const resetEnd = LAP_3_RESET_OFFSET + 4 + source.readUInt32LE(LAP_3_RESET_OFFSET);
  // The next segment starts a fresh detector, so the reported lap time never reaches the old one.
  const nextSegmentLimit = resetEnd + 200_000;
  let frameCount = 0;
  let nextSegmentEnd = resetEnd;
  for (const record of iterateSessionCaptureRecords(source)) {
    if (record.kind !== "frame") continue;
    if (record.endOffset > nextSegmentLimit) break;
    frameCount++;
    nextSegmentEnd = record.endOffset;
  }
  const directory = mkdtempSync(join(tmpdir(), "raceiq-capture-lap-detection-"));
  try {
    const capture = join(directory, "acc-boundary.bin.gz");
    writeFileSync(capture, gzipSync(Buffer.concat([
      encodeMetaFrame(frameCount),
      source.subarray(12, resetEnd),
      encodeSegmentBoundaryFrame(),
      source.subarray(resetEnd, nextSegmentEnd),
    ])));
    const db = new CapturingDbAdapter();
    const replay = await detectCaptureLaps({ rawFile: capture, source: null, gameId: "acc", carId: "33", trackId: "8" } as never, getServerGame("acc"), db, { allowLegacyFullFrames: true });
    const completed = db.laps.filter(lap => lap.lapNumber <= 3);
    expect(completed.map(lap => [lap.lapNumber, lap.lapTime, lap.rawByteOffset, lap.rawFrameCount, replay!.ownedCloseLaps.has(lap)])).toEqual([
      [1, 132.18, 12, 7339, true],
      [2, 90.572, 22_780_268, 5769, true],
      [3, 118.377, 40_687_244, 7500, true],
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 120_000);

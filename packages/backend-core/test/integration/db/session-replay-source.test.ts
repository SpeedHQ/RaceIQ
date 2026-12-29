import { expect, test } from "bun:test";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { getSessionTelemetryReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { GameId } from "@raceiq/shared/games/ids";

const NATIVE_SPOTTER_LIMITATIONS = ["native-spotter-requires-captured-car-left-right", "v2-and-ibt-session-info-limitations"];
const EXPECTED: [GameId, string[], boolean][] = [
  ["fm-2023", ["player-only-telemetry", "source-clock-not-captured"], false],
  ["acc", ["persisted-source-not-captured:broadcast", "source-clock-not-captured"], false],
  ["ac-evo", ["persisted-source-not-captured:broadcast", "source-clock-not-captured", "inherited-acc-broadcast-mappings-excluded"], false],
  ["f1-2025", ["no-game-branch:spotter"], true],
  ["iracing", NATIVE_SPOTTER_LIMITATIONS, true],
  ["lmu", NATIVE_SPOTTER_LIMITATIONS, false],
];

test.each(EXPECTED)("a %s session without a recording replays nothing and states what is missing", async (gameId, limitations, sourceClockCaptured) => {
  const sessionId = await insertSession("1", "1", gameId);
  try {
    expect(await getSessionTelemetryReplaySource(sessionId, gameId)).toEqual({
      packets: [],
      sourceProfile: {
        gameId,
        captureKind: "capture",
        limitations,
        sourceClockCaptured,
        opponentSourceCapture: gameId === "acc" ? { source: "acc-broadcast", status: "unavailable", recordCount: 0 } : null,
        segmentCount: 0,
        skippedMalformedFrames: 0,
        nativeSessionInfo: gameId === "iracing",
        retainedPrefix: false,
      },
    });
  } finally {
    await deleteSession(sessionId);
  }
});

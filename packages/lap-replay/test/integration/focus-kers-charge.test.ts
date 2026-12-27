import { expect, test } from "bun:test";
import { resolveTelemetryReplay } from "@raceiq/backend-core/telemetry/replay";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ReplaySession, SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { semanticReplayIds } from "../../server/replay-request";
import { prepareSpectateLap } from "../../ui/spectate-replay";
import { availableSpectateFocusModes, buildSpectateFocus } from "../../ui/spectate-focus";

initGameAdapters();

const packets = (batteryChargeFraction?: number) => Array.from({ length: 5 }, (_, index) => ({
  gameId: "ac-evo", TimestampMS: index * 50, CurrentLap: index * 0.05, DistanceTraveled: index * 2, acc: { acEvo: { batteryChargeFraction } },
}) as unknown as TelemetryPacket);

/** The replay the server sends for these packets, prepared like the page does. */
function replayOf(charge?: number) {
  const source = { id: 1, sessionId: 1, createdAt: "2026-01-01 00:00:00", gameId: "ac-evo" as const, source: null, rawFile: null, carId: "car", trackId: "track", rawByteOffset: null, rawFrameCount: null, captureFormatVersion: null };
  const replay = resolveTelemetryReplay(1, source, packets(charge), semanticReplayIds("ac-evo"));
  return { gameId: "ac-evo", a: prepareSpectateLap(replay as unknown as SemanticLapTelemetry), b: null } as unknown as ReplaySession;
}

test("the KERS charge in Evo packets reaches the battery focus, an empty battery included", () => {
  const colors = [0, 0.5, 1].map((charge) => {
    const pair = replayOf(charge);
    expect(availableSpectateFocusModes(pair)).toContain("battery");
    return buildSpectateFocus(pair, "battery").color(pair.a.samples[1]!);
  });
  expect(colors).toEqual(["--telemetry-ers-mode-medium", "--telemetry-ers-mode-hotlap", "--telemetry-ers-mode-overtake"]);
});

test("Evo packets without a KERS charge give no battery focus", () => {
  expect(availableSpectateFocusModes(replayOf())).not.toContain("battery");
});

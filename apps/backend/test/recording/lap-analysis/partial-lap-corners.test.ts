import { afterAll, beforeAll, expect, test } from "bun:test";
import { createCornerMetricsTool } from "@raceiq/assistant/mastra/tools/corner-metrics";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { resolveLapCorners, resolveLapSegments } from "../../../src/tracks/corner-resolution";
import { prepareCapture } from "../../support/session-capture/prepared-captures";
import type { RecordedCapture } from "../../support/session-capture/record-capture";

let capture: RecordedCapture;
beforeAll(async () => {
  initGameAdapters();
  initServerGameAdapters();
  capture = await prepareCapture("f1-2025-2026-04-22T11-42-43-029Z");
}, 90_000);
afterAll(() => capture.dispose());

interface Result { speedUnit: "mph" | "kmh"; corners: { label: string; timeInCorner: number; minSpeed: number }[] }

test("corner metrics measure the real corner on a lap whose recording starts after the line", async () => {
  const ids = capture.laps.map(({ lapId }) => lapId);
  const tool = createCornerMetricsTool(resolveLapCorners);
  const execute = tool.execute as unknown as (input: object, context: object) => Promise<Result>;
  for (const lapId of ids) {
    const lap = (await getLapById(lapId))!;
    const segment = (await resolveLapSegments(lap.trackId, lap.gameId)).find(({ type }) => type === "corner")!;
    const inside = lap.telemetry.filter((packet) => {
      const fraction = packet.DistanceTraveled / packet.f1!.trackLength!;
      return fraction >= segment.startFrac && fraction <= segment.endFrac;
    });
    const { speedUnit, corners: [corner] } = await execute({ lapId, cornerId: 1 }, { requestContext: bindLapScope(undefined, ids, "f1-2025") });
    expect(Math.abs(corner!.timeInCorner - inside.length / 60)).toBeLessThan(0.05);
    const slowest = Math.min(...inside.map(({ VelocityX, VelocityY, VelocityZ }) => Math.hypot(VelocityX, VelocityY, VelocityZ)));
    expect(corner!.minSpeed / slowest).toBeCloseTo(speedUnit === "kmh" ? 3.6 : 2.237, 1);
  }
});

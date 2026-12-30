import { afterEach, expect, spyOn, test } from "bun:test";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { projectFlags } from "@raceiq/overlays/flags";
import { projectRelative } from "@raceiq/overlays/relative";
import { hasSemantic, readSeconds, readSemantic } from "@raceiq/overlays/timing-common";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { initServerGameAdapters } from "../../../src/games/init";
import { replayRoutes } from "../../../src/routes/dev/replay-routes";

initGameAdapters();
initServerGameAdapters();

const publish = spyOn(wsManager, "publishTelemetry");
afterEach(() => publish.mockClear());

/** Runs a recording through its parser, the trackers and the live projector, as the overlay receives it. */
async function overlayFeed(recording: string): Promise<{ schema: LiveTelemetrySchemaMessageV1; frames: LiveTelemetryFrameMessageV1[] }> {
  const response = await replayRoutes.request(`/api/dev/replay/${recording}?packets=200&intervalMs=0`, { method: "POST" });
  expect(response.status).toBe(200);
  const published = publish.mock.calls.map(([publication]) => publication);
  const schema = published.find((publication) => publication.schema)!.schema!;
  return { schema, frames: published.flatMap(({ frame }) => frame ?? []) };
}

const SESSION_CHANNELS = ["timing.session-time-left-ms", "timing.session-time-remain", "session.laps-remaining", "timing.total-laps"];

test("AC Evo reports its tank, sectors and an advancing session clock, and no gap trend without opponents", async () => {
  const { schema, frames } = await overlayFeed("session-ac-evo-mid-2026-04-21T20-24-34-810Z");
  const last = frames.at(-1)!;
  expect(Number(readSemantic(schema, last, "fuel.fuel-capacity"))).toBeCloseTo(117, 1);
  expect(schema.definitions.find(({ semanticId }) => semanticId === "fuel.fuel-capacity")!.unit).toBe("L");
  expect(last.context.sectors!.sectorCount).toBe(3);
  expect(String(readSemantic(schema, last, "session.session-type")).toLowerCase()).toBe("practice");
  const clock = frames.map((frame) => readSeconds(schema, frame, "timing.session-time-left-ms")).filter((seconds) => seconds !== undefined);
  expect(clock.at(-1)!).toBeLessThan(clock[0]!);
  expect(frames.filter(({ context }) => context.gapTrend?.ahead || context.gapTrend?.behind)).toEqual([]);
});

test("iRacing reports the driver's best lap and three sectors", async () => {
  const { frames } = await overlayFeed("iracing-daytona-am-vantage-gt3-pit");
  const { sectors } = frames.at(-1)!.context;
  expect(sectors!.bestLapTime).toBeCloseTo(106.668, 3);
  expect(sectors!.sectorCount).toBe(3);
});

test("Forza reports no opponents, session clock or flags, so those widgets are unsupported", async () => {
  const { schema, frames } = await overlayFeed("fm-2023-2026-04-09T21-55-03-186Z");
  const last = frames.at(-1)!;
  expect(projectRelative(schema, last)).toEqual({ state: "unsupported" });
  expect(projectFlags(schema, last)).toEqual({ state: "unsupported" });
  expect(SESSION_CHANNELS.filter((id) => hasSemantic(schema, id))).toEqual([]);
});

test("ACC reports no opponent gaps but does report its session clock", async () => {
  const { schema, frames } = await overlayFeed("acc-2026-04-23T16-42-16-158Z");
  const last = frames.at(-1)!;
  expect(projectRelative(schema, last)).toEqual({ state: "unsupported" });
  expect(SESSION_CHANNELS.filter((id) => hasSemantic(schema, id))).not.toEqual([]);
  expect(String(readSemantic(schema, last, "session.session-type")).toLowerCase()).toBe("practice");
  expect(readSemantic(schema, last, "timing.lap-number")).toBeGreaterThan(0);
});

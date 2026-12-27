import { beforeAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { decompressIfGzipSync } from "@raceiq/capture-formats/session/framing";
import { parsePacket, readNativeValuesFor, resetParserState } from "@raceiq/backend-core/games/packet-dispatch";
import { readSessionData } from "@raceiq/backend-core/live-strategy/engineer-session-data";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { dumpSourceFrames } from "@raceiq/test-support/data/dump-source-frames";
import { initServerGameAdapters } from "../../../src/games/init";

const FRAMES = 3_000;

beforeAll(() => {
  initGameAdapters();
  initServerGameAdapters();
});

async function newestPacket(gameId: GameId, file: string): Promise<TelemetryPacket> {
  resetParserState(gameId);
  let newest: TelemetryPacket | null = null;
  let count = 0;
  for (const source of dumpSourceFrames(gameId, decompressIfGzipSync(await readFile(new URL(`../../../../../packages/${file}`, import.meta.url))))) {
    newest = parsePacket(source.frame, source.frameTimeMs) ?? newest;
    if (++count >= FRAMES) break;
  }
  return newest!;
}

const NOT_REPORTED = { status: "unavailable", reason: expect.stringContaining("does not report Front brake bias") };
const percent = (value: number | undefined) => ({ name: "brakes.brake-bias", state: "ok", unit: "%", value });

test.each<[GameId, string, (packet: TelemetryPacket) => object]>([
  ["f1-2025", "test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z/f1-2025-2026-04-22T11-42-43-029Z.bin.gz", ({ f1 }) => percent(f1!.frontBrakeBias)],
  ["acc", "test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz", ({ acc }) => percent(acc!.brakeBias * 100)],
  ["ac-evo", "test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz", ({ acc }) => percent(acc!.brakeBias * 100)],
  ["iracing", "test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz", () => percent(57.599998474121094)],
  ["lmu", "game-lmu/test/fixtures/laps/lmu-2026-09-19T20-09-44-686Z.bin.gz", () => NOT_REPORTED],
  ["fm-2023", "test-fixtures/artifacts/sessions/fm-2023-with-pitting.bin.gz", () => NOT_REPORTED],
  ["ams2", "test-fixtures/artifacts/sessions/ams2-race-pit-stop/ams2-race-pit-stop.bin.gz", () => NOT_REPORTED],
])("%s answers a brake bias question or says the game does not report it", async (gameId, file, expected) => {
  const packet = await newestPacket(gameId, file);
  const result = readSessionData({ packet, nativeValues: readNativeValuesFor(packet) }, { search: "brake bias" }, null);
  expect(result.status === "ok" ? result.data.values[0] : result).toMatchObject(expected(packet));
}, 60_000);

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame, registerServerGame } from "@raceiq/game-sdk/games/registry";
import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { suspColor } from "@raceiq/scene-3d/colors";
import { suspensionCornerThresholds } from "@raceiq/scene-3d/suspension";
import { suspensionIdleFromPackets } from "@raceiq/shared/telemetry/suspension-idle";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { testServerAdapters } from "../support/server-games";

initGameAdapters();
testServerAdapters.forEach(registerServerGame);

const RECORDINGS = ["session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz"];
const NORM_FIELDS = ["NormSuspensionTravelFL", "NormSuspensionTravelFR", "NormSuspensionTravelRL", "NormSuspensionTravelRR"] as const;

test.each(RECORDINGS)("%s: a parked AC Evo car is green on every corner", (recording) => {
  const game = getServerGame("ac-evo");
  const parserState = game.createParserState();
  const packets: TelemetryPacket[] = [];
  for (const frame of iterateSessionFrames(gunzipSync(readFileSync(join(ROOT_DIR, "packages/test-fixtures/artifacts/sessions", recording))))) {
    const packet = game.tryParseLapIndex(frame, parserState);
    if (packet) packets.push(packet as unknown as TelemetryPacket);
  }
  const parked = packets.filter(({ Speed }) => Math.abs(Speed) < 0.5);
  expect(parked.length).toBeGreaterThan(1000);
  const thresholds = suspensionCornerThresholds(game.suspensionThresholds.values, suspensionIdleFromPackets(packets)?.norm);
  const colors = NORM_FIELDS.map((field, corner) => [...new Set(parked.map((packet) => suspColor(packet[field], thresholds[corner]!)))]);
  expect(colors).toEqual(Array(4).fill(["var(--severity-nominal)"]));
}, 60_000);

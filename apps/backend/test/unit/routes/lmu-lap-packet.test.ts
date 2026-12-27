import { expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { LMU_OPPONENT_FIELDS } from "../../support/session-capture/lap-parity";
import { lmuLapPacket } from "../../../src/routes/laps/lmu-lap-packet";

test("a lap packet keeps the player's LMU values and drops every other car's", () => {
  const others = Object.fromEntries(LMU_OPPONENT_FIELDS.map((field) => [field, [1]]));
  const packet = { Speed: 50, lmu: { driverName: "Me", lapDistanceM: 12, ...others }, lmuContext: { competitors: [{}], supplemental: [] } } as unknown as TelemetryPacket;
  expect(lmuLapPacket(packet)).toEqual({ Speed: 50, lmu: { driverName: "Me", lapDistanceM: 12 } } as never);
  expect(packet.lmu).toHaveProperty("competitorYaw");
});

test("other games' packets pass through", () => {
  expect(lmuLapPacket({ Speed: 50 } as TelemetryPacket)).toEqual({ Speed: 50 } as never);
});

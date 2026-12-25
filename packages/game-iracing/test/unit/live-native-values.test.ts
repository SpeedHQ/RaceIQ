import { describe, expect, test } from "bun:test";
import { parseIRacingLiveSessionChannels } from "@raceiq/capture-formats/iracing/session-info";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { buildIRacingLiveNativeValues, readIRacingNativeValues } from "../../src/live-native-values";
import { createIRacingParserState } from "../../src/normalizer";

// Driver list in driver order with gaps in CarIdx (1, 3 and 4 are empty).
const SESSION_INFO = [
  "---",
  "DriverInfo:",
  " DriverCarIdx: 2",
  " Drivers:",
  " - CarIdx: 5",
  "   UserName: Other Driver",
  "   CarIsPaceCar: 0",
  "   CarClassEstLapTime: 101.5000",
  " - CarIdx: 0",
  "   UserName: Pace Car",
  "   CarIsPaceCar: 1",
  "   CarClassEstLapTime: 0.0000",
  " - CarIdx: 2",
  "   UserName: Me",
  "   CarIsPaceCar: 0",
  "   CarClassEstLapTime: 100.0000",
  "SessionInfo:",
  " Sessions:",
  " - SessionNum: 0",
  "   SessionType: Practice",
  "   ResultsPositions:",
  "   - Position: 1",
  "     CarIdx: 5",
  " - SessionNum: 1",
  "   SessionType: Race",
  " CurrentSessionNum: 1",
  "...",
].join("\n");

describe("iRacing live session channels", () => {
  test("indexes driver channels by CarIdx rather than driver-list order", () => {
    const channels = parseIRacingLiveSessionChannels(SESSION_INFO, 1);
    expect(channels["SessionInfo.DriverInfo.Drivers[].UserName"]).toEqual(["Pace Car", "", "Me", "", "", "Other Driver"]);
    expect(channels["SessionInfo.DriverInfo.Drivers[].CarIsPaceCar"]).toEqual([true, false, false, false, false, false]);
    expect(channels["SessionInfo.DriverInfo.Drivers[].CarClassEstLapTime"]).toEqual([0, 0, 100, 0, 0, 101.5]);
  });

  test("selects the session type for the current session number", () => {
    expect(parseIRacingLiveSessionChannels(SESSION_INFO, 0)["SessionInfo.SessionInfo.Sessions[].SessionType"]).toBe("Practice");
    expect(parseIRacingLiveSessionChannels(SESSION_INFO, 1)["SessionInfo.SessionInfo.Sessions[].SessionType"]).toBe("Race");
  });
});

describe("live iRacing frame", () => {
  test("snapshots source values and aligned session channels, reparsing only on change", () => {
    const state = createIRacingParserState();
    state.source.session = { sessionNum: 1 } as never;
    state.source.sessionInfo = SESSION_INFO;
    // A referenced channel holding an array must be copied; unreferenced variables are skipped.
    const referenced = [0.011];
    state.source.values = { LFshockDefl: referenced, Speed: 40, CarIdxPosition: [1, 2], UnreferencedVariable: 123 };
    const first = buildIRacingLiveNativeValues(state)!;
    referenced[0] = 9;
    expect(first.LFshockDefl).toEqual([0.011]);
    expect(first.Speed).toBe(40);
    expect("UnreferencedVariable" in first).toBe(false);
    expect(first["SessionInfo.DriverInfo.Drivers[].UserName"]).toEqual(["Pace Car", "", "Me", "", "", "Other Driver"]);
    const second = buildIRacingLiveNativeValues(state)!;
    expect(second["SessionInfo.DriverInfo.Drivers[].UserName"]).toBe(first["SessionInfo.DriverInfo.Drivers[].UserName"]);
  });

  test("resolves iRacing.* native sources that were unavailable without nativeValues", () => {
    const state = createIRacingParserState();
    state.source.session = { sessionNum: 1 } as never;
    state.source.sessionInfo = SESSION_INFO;
    state.source.values = { LFshockDefl: 0.011, RFshockDefl: 0.012, LRshockDefl: 0.013, RRshockDefl: 0.014 };
    const nativeValues = buildIRacingLiveNativeValues(state);

    const packet = { gameId: "iracing", TimestampMS: 1000, Speed: 40, iracing: { driverCarIdx: 2 } } as unknown as TelemetryPacket;
    const resolve = (withNative: boolean) => {
      const projection = new LiveTelemetryProjector().project({ packet, nativeValues: withNative ? nativeValues : undefined, sessionId: 1, receivedAtMs: 1100 });
      const index = projection.schema!.definitions.findIndex((definition) => definition.semanticId === "suspension.suspension-travel-m");
      expect(index).toBeGreaterThanOrEqual(0);
      return { value: projection.frame!.values[index], state: projection.frame!.states?.[index] };
    };

    expect(resolve(false).state).toBeDefined();
    const live = resolve(true);
    expect(live.state).toBeUndefined();
    expect(live.value).toEqual([0.011, 0.012, 0.013, 0.014]);
  });
});

test("on-demand values include channels and setup that live frames leave out", () => {
  const state = createIRacingParserState();
  expect(readIRacingNativeValues(state)).toBeUndefined();
  state.source.session = { sessionNum: 1 } as never;
  state.source.sessionInfo = SESSION_INFO.replace("...", [
    "CarSetup:", " UpdateCount: 3", " Chassis:", "  BrakesInCar:", "   BrakePressureBias: 54.5%", "  LeftFront:", "   ColdPressure: 152 kPa", " TiresAero:", "  LeftFront:", "   StartingPressure: 140 kPa", "...",
  ].join("\n"));
  state.source.values = { dcBrakeBias: 54.5, Speed: 40 };
  expect(readIRacingNativeValues(state)).toMatchObject({
    dcBrakeBias: 54.5,
    Speed: 40,
    "SessionInfo.CarSetup.UpdateCount": "3",
    "SessionInfo.CarSetup.Chassis.BrakesInCar.BrakePressureBias": "54.5%",
    "SessionInfo.CarSetup.Chassis.LeftFront.ColdPressure": "152 kPa",
    "SessionInfo.CarSetup.TiresAero.LeftFront.StartingPressure": "140 kPa",
  });
});

import { describe, expect, test } from "bun:test";
import { GRAPHICS, PHYSICS, STATIC } from "@raceiq/capture-formats/acc/structs";
import { ACC_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { getAccCarByModel } from "@raceiq/game-acc-metadata/racing/cars/acc";
import { getAccTrackByName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { accParser } from "../../src/game-parser";
import { parseAccLapIndex } from "../../src/lap-index";
import { parseAccBuffers } from "../../src/parser";
import { makeGraphicsBuf, makePhysicsBuf, makeStaticBuf } from "../support/acc-buffers";

describe("ACC packet fields", () => {
  test.each([[-1, 0], [0, 0], [1, 11], [2, 1], [7, 6]])("native gear %d becomes packet gear %d", (native, expected) => {
    expect(parseAccBuffers(makePhysicsBuf({ gear: native }), makeGraphicsBuf(), makeStaticBuf())!.Gear).toBe(expected);
  });

  test("unset lap times read as 0 in the full and compact parsers", () => {
    const graphics = makeGraphicsBuf({ iCurrentTime: 12_345, iLastTime: 0x7fffffff, iBestTime: -1 });
    const full = parseAccBuffers(makePhysicsBuf(), graphics, makeStaticBuf());
    const compact = parseAccLapIndex(makePhysicsBuf(), graphics, makeStaticBuf(), "", "");
    expect(full).toMatchObject({ CurrentLap: 12.345, LastLap: 0, BestLap: 0 });
    expect(compact).toMatchObject({ CurrentLap: 12.345, LastLap: 0, BestLap: 0 });
  });

  test.each([[1, 1, "in_pit"], [0, 1, "pit_lane"], [0, 0, "out"]] as const)("pit box %d and pit lane %d read as %s", (isInPit, isInPitLane, expected) => {
    const graphics = makeGraphicsBuf();
    graphics.writeInt32LE(isInPit, GRAPHICS.isInPit.offset);
    graphics.writeInt32LE(isInPitLane, GRAPHICS.isInPitLane.offset);
    expect(parseAccBuffers(makePhysicsBuf(), graphics, makeStaticBuf())!.acc!.pitStatus).toBe(expected);
    expect(parseAccLapIndex(makePhysicsBuf(), graphics, makeStaticBuf(), "", "")!.acc!.pitStatus).toBe(expected);
  });

  test.each([[42, 5], [43, 0], [0, 0]])("position follows the slot listing player car %d", (playerCarId, slot) => {
    const graphics = makeGraphicsBuf();
    graphics.writeInt32LE(playerCarId, GRAPHICS.playerCarID.offset);
    graphics.writeInt32LE(42, GRAPHICS.carIDBase.offset + 5 * 4);
    graphics.writeFloatLE(1, GRAPHICS.carCoordinatesBase.offset);
    graphics.writeFloatLE(6, GRAPHICS.carCoordinatesBase.offset + 5 * 12);
    expect(parseAccBuffers(makePhysicsBuf(), graphics, makeStaticBuf())!.PositionX).toBe(slot + 1);
  });

  test("static page supplies the rev limit and suspension maximum", () => {
    const physics = makePhysicsBuf();
    physics.writeFloatLE(0.25, PHYSICS.suspTravelFL.offset);
    physics.writeFloatLE(0.25, PHYSICS.suspTravelFR.offset);
    const staticData = makeStaticBuf({ maxRpm: 8650 });
    staticData.writeFloatLE(0.5, STATIC.suspMaxFL.offset);
    expect(parseAccBuffers(physics, makeGraphicsBuf(), staticData)).toMatchObject({
      EngineMaxRpm: 8650, NormSuspensionTravelFL: 0.5, NormSuspensionTravelFR: 0,
    });
    physics.writeInt32LE(9100, PHYSICS.currentMaxRpm.offset);
    expect(parseAccBuffers(physics, makeGraphicsBuf(), staticData)!.EngineMaxRpm).toBe(9100);
  });
});

describe("ACC packed-frame identity", () => {
  const parse = (carOrdinal: number, trackOrdinal: number, staticData: Buffer) =>
    accParser.tryParse(packTriplet(ACC_PACKED_MAGIC, carOrdinal, trackOrdinal, makePhysicsBuf(), makeGraphicsBuf(), staticData), null, 1_000);

  test("known static-page names win over packed ordinals", () => {
    expect(parse(9001, 9002, makeStaticBuf({ carModel: "bmw_m4_gt3", track: "monza" }))).toMatchObject({
      carId: String(getAccCarByModel("bmw_m4_gt3")!.id),
      trackId: String(getAccTrackByName("monza")!.id),
      TimestampMS: 1_000,
    });
  });

  test("blank or unknown names keep the ordinals, and unresolved ordinals stay blank", () => {
    expect(parse(9001, 9002, makeStaticBuf({ carModel: "", track: "future_track" }))).toMatchObject({ carId: "9001", trackId: "9002" });
    expect(parse(-1, -1, makeStaticBuf({ carModel: "", track: "" }))).toMatchObject({ carId: "", trackId: "" });
  });
});

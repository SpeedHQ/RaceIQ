import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";
import { PHYSICS as ACC_PHYSICS, GRAPHICS as ACC_GRAPHICS, STATIC as ACC_STATIC, FLAG_STATUS } from "@raceiq/capture-formats/acc/structs";
import { readWString } from "./utils";
import { getAccParserCarByModel, getAccParserTrackByName } from "@raceiq/game-acc-metadata/parser-data-resolver";
import { SESSION_TYPE_NAMES, accIsValidLap, accLapSeconds, accPitStatus, accPlayerSlot, accSessionTimeLeftMs, accTotalLaps, hasAccPages } from "./parser";

/** Direct detector projection for packed ACC frames. No TelemetryPacket allocation. */
export function parseAccLapIndex(physics: Buffer, graphics: Buffer, stat: Buffer, carId: string, trackId: string, timestampMs = 0): LapIndexPacket | null {
  if (!hasAccPages(physics, graphics, stat)) return null;
  const cm = readWString(stat, ACC_STATIC.carModel.offset, ACC_STATIC.carModel.size);
  const tn = readWString(stat, ACC_STATIC.track.offset, ACC_STATIC.track.size);
  carId = String(getAccParserCarByModel(cm)?.id ?? carId);
  trackId = String(getAccParserTrackByName(tn)?.id ?? trackId);
  const i = (o: number) => graphics.readInt32LE(o);
  const f = (o: number) => physics.readFloatLE(o);
  const coord = ACC_GRAPHICS.carCoordinatesBase.offset + accPlayerSlot(graphics) * 12;
  const sessionType = i(ACC_GRAPHICS.session.offset);
  const flagStatus = i(ACC_GRAPHICS.flag.offset);
  const packet: LapIndexPacket = {
    gameId: "acc", IsRaceOn: i(ACC_GRAPHICS.status.offset) === 2 ? 1 : 0, TimestampMS: timestampMs,
    carId, trackId, CarPerformanceIndex: 0, CarClass: 0, LapNumber: i(ACC_GRAPHICS.completedLaps.offset) + 1,
    CurrentLap: accLapSeconds(i(ACC_GRAPHICS.iCurrentTime.offset)),
    LastLap: accLapSeconds(i(ACC_GRAPHICS.iLastTime.offset)), BestLap: accLapSeconds(i(ACC_GRAPHICS.iBestTime.offset)),
    DistanceTraveled: graphics.readFloatLE(ACC_GRAPHICS.distanceTraveled.offset), PositionX: graphics.readFloatLE(coord), PositionY: graphics.readFloatLE(coord + 4), PositionZ: graphics.readFloatLE(coord + 8),
    Speed: f(ACC_PHYSICS.speedKmh.offset) / 3.6,
    Yaw: f(ACC_PHYSICS.heading.offset), Fuel: f(ACC_PHYSICS.fuel.offset),
    TireWearFL: f(ACC_PHYSICS.tyreWearFL.offset), TireWearFR: f(ACC_PHYSICS.tyreWearFR.offset), TireWearRL: f(ACC_PHYSICS.tyreWearRL.offset), TireWearRR: f(ACC_PHYSICS.tyreWearRR.offset),
    RacePosition: i(ACC_GRAPHICS.position.offset), WheelOnRumbleStripFL: 0, WheelOnRumbleStripFR: 0, WheelOnRumbleStripRL: 0, WheelOnRumbleStripRR: 0,
    acc: { sessionType: SESSION_TYPE_NAMES[sessionType] ?? "unknown", sessionTimeLeftMs: accSessionTimeLeftMs(graphics), totalLaps: accTotalLaps(graphics), flagStatus: FLAG_STATUS[flagStatus] ?? "none", pitStatus: accPitStatus(graphics), currentSectorIndex: i(ACC_GRAPHICS.currentSectorIndex.offset), lastSectorTime: i(ACC_GRAPHICS.lastSectorTime.offset), isValidLap: accIsValidLap(graphics) } as never,
  };
  return packet;
}

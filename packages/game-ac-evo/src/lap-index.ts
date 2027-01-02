import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";
import {
  hasRequiredBufferSizes,
  isAcEvoSessionOver,
  normalizeAcEvoSuspensionTravel,
  resolveAcEvoCarIdentity,
  resolveAcEvoPitStatus,
  resolveAcEvoValidLap,
  type AcEvoParserCache,
} from "./parser";
import { PHYSICS as EVO_PHYSICS, GRAPHICS_EVO, STATIC_EVO, ACEVO_STATUS, ACEVO_FLAG_NAMES } from "@raceiq/capture-formats/ac-evo/structs";
import { holdsPreviousSessionLaps, readCString, resolveAcEvoSessionType } from "./utils";
import { calibratePlayerSlot } from "./player-slot";
import { integrateDistance } from "./distance";
import { readAcEvoSessionPhase } from "./time-attack";

function positiveSeconds(milliseconds: number): number {
  return milliseconds > 0 ? milliseconds / 1000 : 0;
}

export function parseAcEvoLapIndex(physics: Buffer, graphics: Buffer, stat: Buffer, cache: AcEvoParserCache, timestampMs = 0): LapIndexPacket | null {
  if (!hasRequiredBufferSizes(physics, graphics, stat)) return null;
  const status = graphics.readInt32LE(GRAPHICS_EVO.status.offset);
  if (isAcEvoSessionOver(status)) return null;
  const { carModelStr: car, trackStr: track, trackCfgStr: cfg } = resolveAcEvoCarIdentity(graphics, stat, cache);
  const speed = physics.readFloatLE(EVO_PHYSICS.speedKmh.offset) / 3.6;
  const distance = integrateDistance(cache.distanceState, physics.readInt32LE(EVO_PHYSICS.packetId.offset), speed, graphics.readFloatLE(GRAPHICS_EVO.current_km.offset));
  const activeCars = graphics.readUInt8(GRAPHICS_EVO.active_cars.offset);
  if (cache.playerSlotState.slot === -1) {
    calibratePlayerSlot(physics, graphics, cache.playerSlotState, activeCars);
  }
  const playerSlot = cache.playerSlotState.slot === -1 ? 0 : cache.playerSlotState.slot;
  const coordinateBase = GRAPHICS_EVO.car_coordinates_base.offset + playerSlot * 12;
  const racePosition = graphics.readUInt32LE(GRAPHICS_EVO.current_pos.offset) + 1;
  const isInPitLane = graphics.readUInt8(GRAPHICS_EVO.is_in_pit_lane.offset);
  const isInPitBox = graphics.readUInt8(GRAPHICS_EVO.is_in_pit_box.offset);
  const pitStatus = resolveAcEvoPitStatus(isInPitBox, isInPitLane, graphics.readInt32LE(GRAPHICS_EVO.car_location.offset));
  const flagStatus = ACEVO_FLAG_NAMES[graphics.readInt32LE(GRAPHICS_EVO.flag.offset)] ?? "none";
  const sessionName = readCString(stat, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size);
  const staleLaps = holdsPreviousSessionLaps(graphics);
  const sessionType = resolveAcEvoSessionType(stat, graphics);
  const isValidLap = resolveAcEvoValidLap(graphics.readUInt8(GRAPHICS_EVO.is_valid_lap.offset), isInPitLane, isInPitBox);
  const suspFL = physics.readFloatLE(EVO_PHYSICS.suspTravelFL.offset);
  const suspFR = physics.readFloatLE(EVO_PHYSICS.suspTravelFR.offset);
  const suspRL = physics.readFloatLE(EVO_PHYSICS.suspTravelRL.offset);
  const suspRR = physics.readFloatLE(EVO_PHYSICS.suspTravelRR.offset);
  return {
    gameId: "ac-evo",
    acEvoIdentity: { carName: car, trackName: track, trackConfiguration: cfg },
    carId: cache.carId,
    trackId: cache.trackId,
    carModelName: car || undefined,
    IsRaceOn: status === ACEVO_STATUS.AC_LIVE ? 1 : 0,
    CarPerformanceIndex: 0,
    CarClass: 0,
    TimestampMS: timestampMs,
    LapNumber: staleLaps ? 1 : graphics.readInt32LE(GRAPHICS_EVO.total_lap_count.offset) + 1,
    CurrentLap: staleLaps ? 0 : positiveSeconds(graphics.readInt32LE(GRAPHICS_EVO.current_lap_time_ms.offset)),
    LastLap: staleLaps ? 0 : positiveSeconds(graphics.readInt32LE(GRAPHICS_EVO.last_laptime_ms.offset)),
    BestLap: staleLaps ? 0 : positiveSeconds(graphics.readInt32LE(GRAPHICS_EVO.best_laptime_ms.offset)),
    DistanceTraveled: distance,
    PositionX: graphics.readFloatLE(coordinateBase),
    PositionY: graphics.readFloatLE(coordinateBase + 4),
    PositionZ: graphics.readFloatLE(coordinateBase + 8),
    Speed: speed,
    Yaw: -physics.readFloatLE(EVO_PHYSICS.heading.offset),
    Fuel: physics.readFloatLE(EVO_PHYSICS.fuel.offset),
    TireWearFL: physics.readFloatLE(EVO_PHYSICS.tyreWearFL.offset),
    TireWearFR: physics.readFloatLE(EVO_PHYSICS.tyreWearFR.offset),
    TireWearRL: physics.readFloatLE(EVO_PHYSICS.tyreWearRL.offset),
    TireWearRR: physics.readFloatLE(EVO_PHYSICS.tyreWearRR.offset),
    SuspensionTravelMFL: suspFL,
    SuspensionTravelMFR: suspFR,
    SuspensionTravelMRL: suspRL,
    SuspensionTravelMRR: suspRR,
    NormSuspensionTravelFL: normalizeAcEvoSuspensionTravel(suspFL),
    NormSuspensionTravelFR: normalizeAcEvoSuspensionTravel(suspFR),
    NormSuspensionTravelRL: normalizeAcEvoSuspensionTravel(suspRL),
    NormSuspensionTravelRR: normalizeAcEvoSuspensionTravel(suspRR),
    RacePosition: racePosition,
    acc: {
      isValidLap, pitStatus, flagStatus,
      acEvo: { sessionType, sessionName, sessionPhase: readAcEvoSessionPhase(graphics), normalizedCarPosition: graphics.readFloatLE(GRAPHICS_EVO.npos.offset) } as Pick<NonNullable<NonNullable<LapIndexPacket["acc"]>["acEvo"]>, "sessionType" | "sessionName" | "sessionPhase" | "normalizedCarPosition">,
    } as NonNullable<LapIndexPacket["acc"]>,
    WheelOnRumbleStripFL: 0,
    WheelOnRumbleStripFR: 0,
    WheelOnRumbleStripRL: 0,
    WheelOnRumbleStripRR: 0,
  };
}

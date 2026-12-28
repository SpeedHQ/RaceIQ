import { expect } from "bun:test";
import {
  LMU_GAME_VERSION_OFFSET,
  LMU_SCORING_INFO,
  LMU_SCORING_INFO_OFFSET,
  LMU_SCORING_VEHICLE,
  LMU_SCORING_VEHICLE_SIZE,
  LMU_SCORING_VEHICLES_OFFSET,
  LMU_SESSION_EVENT_OFFSET,
  LMU_SHARED_MEMORY_SIZE,
  LMU_TELEMETRY,
  LMU_TELEMETRY_HEADER_OFFSET,
  LMU_TELEMETRY_INFO_OFFSET,
  LMU_WHEEL,
  LMU_WHEEL_SIZE,
} from "@raceiq/capture-formats/lmu/layout";

function writeCString(
  buffer: Buffer,
  offset: number,
  length: number,
  value: string,
): void {
  Buffer.from(value, "utf8").copy(buffer, offset, 0, length - 1);
}

export function lmuSharedMemoryFixture(): Buffer {
  const memory = Buffer.alloc(LMU_SHARED_MEMORY_SIZE);
  memory.writeInt32LE(1202, LMU_GAME_VERSION_OFFSET);
  memory.writeUInt32LE(9, LMU_SESSION_EVENT_OFFSET);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET);
  memory.writeUInt8(0, LMU_TELEMETRY_HEADER_OFFSET + 1);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET + 2);

  const telemetry = LMU_TELEMETRY_INFO_OFFSET;
  memory.writeInt32LE(42, telemetry + LMU_TELEMETRY.id);
  memory.writeDoubleLE(321.5, telemetry + LMU_TELEMETRY.elapsedTime);
  memory.writeInt32LE(3, telemetry + LMU_TELEMETRY.lapNumber);
  memory.writeDoubleLE(300, telemetry + LMU_TELEMETRY.lapStartElapsedTime);
  writeCString(memory, telemetry + LMU_TELEMETRY.vehicleName, 64, "Ferrari 499P #50");
  writeCString(memory, telemetry + LMU_TELEMETRY.trackName, 64, "Circuit de la Sarthe");
  writeCString(memory, telemetry + LMU_TELEMETRY.vehicleModel, 30, "Ferrari 499P");
  memory.writeUInt8(0, telemetry + LMU_TELEMETRY.vehicleClass);
  memory.writeDoubleLE(12, telemetry + LMU_TELEMETRY.position);
  memory.writeDoubleLE(3, telemetry + LMU_TELEMETRY.position + 8);
  memory.writeDoubleLE(45, telemetry + LMU_TELEMETRY.position + 16);
  memory.writeDoubleLE(-70, telemetry + LMU_TELEMETRY.localVelocity + 16);
  memory.writeDoubleLE(2, telemetry + LMU_TELEMETRY.localAcceleration);
  memory.writeDoubleLE(-4, telemetry + LMU_TELEMETRY.localAcceleration + 16);
  memory.writeDoubleLE(1, telemetry + LMU_TELEMETRY.orientation);
  memory.writeDoubleLE(1, telemetry + LMU_TELEMETRY.orientation + 24 + 8);
  memory.writeDoubleLE(-1, telemetry + LMU_TELEMETRY.orientation + 48 + 16);
  memory.writeInt32LE(4, telemetry + LMU_TELEMETRY.gear);
  memory.writeDoubleLE(8_000, telemetry + LMU_TELEMETRY.engineRpm);
  memory.writeDoubleLE(10_500, telemetry + LMU_TELEMETRY.engineMaxRpm);
  memory.writeDoubleLE(0.75, telemetry + LMU_TELEMETRY.throttle);
  memory.writeDoubleLE(0.2, telemetry + LMU_TELEMETRY.brake);
  memory.writeDoubleLE(-0.3, telemetry + LMU_TELEMETRY.steering);
  memory.writeDoubleLE(0.1, telemetry + LMU_TELEMETRY.clutch);
  memory.writeDoubleLE(42, telemetry + LMU_TELEMETRY.fuel);
  memory.writeDoubleLE(90, telemetry + LMU_TELEMETRY.fuelCapacity);
  memory.writeInt32LE(1, telemetry + LMU_TELEMETRY.currentSector);
  memory.writeUInt8(1, telemetry + LMU_TELEMETRY.rearFlapActivated);
  memory.writeUInt8(1, telemetry + LMU_TELEMETRY.tcActive);
  memory.writeUInt8(5, telemetry + LMU_TELEMETRY.tc);
  memory.writeUInt8(2, telemetry + LMU_TELEMETRY.abs);
  memory.writeUInt8(1, telemetry + LMU_TELEMETRY.absActive);
  memory.writeUInt8(6, telemetry + LMU_TELEMETRY.tcCut);
  memory.writeFloatLE(72, telemetry + LMU_TELEMETRY.stateOfCharge);
  memory.writeFloatLE(63, telemetry + LMU_TELEMETRY.virtualEnergy);
  memory.writeFloatLE(-80, telemetry + LMU_TELEMETRY.regenKw);

  for (let index = 0; index < 4; index++) {
    const wheel = telemetry + LMU_TELEMETRY.wheels + index * LMU_WHEEL_SIZE;
    memory.writeDoubleLE(0.04 + index * 0.001, wheel + LMU_WHEEL.suspensionDeflection);
    memory.writeDoubleLE(500 + index * 10, wheel + LMU_WHEEL.brakeTemperature);
    memory.writeDoubleLE(-(210 + index), wheel + LMU_WHEEL.rotation);
    memory.writeDoubleLE(1 + index, wheel + LMU_WHEEL.longitudinalPatchVelocity);
    memory.writeDoubleLE(70, wheel + LMU_WHEEL.longitudinalGroundVelocity);
    memory.writeDoubleLE(0.7, wheel + LMU_WHEEL.lateralPatchVelocity);
    memory.writeDoubleLE(180 + index, wheel + LMU_WHEEL.pressureKpa);
    memory.writeDoubleLE(363.15 + index, wheel + LMU_WHEEL.temperature);
    memory.writeDoubleLE(365.15 + index, wheel + LMU_WHEEL.temperature + 8);
    memory.writeDoubleLE(367.15 + index, wheel + LMU_WHEEL.temperature + 16);
    memory.writeDoubleLE(0.1 + index * 0.01, wheel + LMU_WHEEL.wear);
    memory.writeDoubleLE(360.15 + index, wheel + LMU_WHEEL.tireCarcassTemperature);
    memory.writeUInt8([1, 0, 1, 0][index]!, wheel + LMU_WHEEL.flat);
    memory.writeUInt8([0, 1, 0, 1][index]!, wheel + LMU_WHEEL.detached);
  }

  memory.writeDoubleLE(13_626, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.lapDistance);
  memory.writeInt32LE(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
  memory.writeUInt8(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.inRealtime);
  memory.writeDoubleLE(24, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.ambientTemperature);
  memory.writeInt32LE(10, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.session);
  memory.writeDoubleLE(31, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.trackTemperature);
  writeCString(memory, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.trackName, 64, "Circuit de la Sarthe");
  writeCString(memory, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.playerName, 32, "Test Driver");

  const scoring = LMU_SCORING_VEHICLES_OFFSET;
  memory.writeInt32LE(42, scoring + LMU_SCORING_VEHICLE.id);
  writeCString(memory, scoring + LMU_SCORING_VEHICLE.driverName, 32, "Test Driver");
  writeCString(memory, scoring + LMU_SCORING_VEHICLE.vehicleName, 64, "Ferrari 499P #50");
  memory.writeInt16LE(2, scoring + LMU_SCORING_VEHICLE.totalLaps);
  memory.writeDoubleLE(5_000, scoring + LMU_SCORING_VEHICLE.lapDistance);
  memory.writeDoubleLE(230.5, scoring + LMU_SCORING_VEHICLE.bestLapTime);
  memory.writeDoubleLE(232.25, scoring + LMU_SCORING_VEHICLE.lastLapTime);
  memory.writeUInt8(1, scoring + LMU_SCORING_VEHICLE.isPlayer);
  memory.writeUInt8(2, scoring + LMU_SCORING_VEHICLE.place);
  memory.writeUInt8(0, scoring + LMU_SCORING_VEHICLE.inPits);
  expect(scoring + LMU_SCORING_VEHICLE_SIZE).toBeLessThan(LMU_TELEMETRY_INFO_OFFSET);
  return memory;
}

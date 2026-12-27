import { PHYSICS, GRAPHICS, STATIC } from "@raceiq/capture-formats/acc/structs";

/** Helper: create a minimal physics buffer with given values */
export function makePhysicsBuf(overrides: Record<string, number> = {}): Buffer {
  const buf = Buffer.alloc(PHYSICS.SIZE);
  buf.writeFloatLE(overrides.gas ?? 0.8, PHYSICS.gas.offset);
  buf.writeFloatLE(overrides.brake ?? 0.0, PHYSICS.brake.offset);
  buf.writeFloatLE(overrides.fuel ?? 50.0, PHYSICS.fuel.offset);
  buf.writeInt32LE(overrides.gear ?? 4, PHYSICS.gear.offset);
  buf.writeInt32LE(overrides.rpms ?? 7500, PHYSICS.rpms.offset);
  buf.writeFloatLE(overrides.steerAngle ?? 0.1, PHYSICS.steerAngle.offset);
  buf.writeFloatLE(overrides.speedKmh ?? 180.0, PHYSICS.speedKmh.offset);
  buf.writeFloatLE(overrides.heading ?? 1.5, PHYSICS.heading.offset);
  buf.writeFloatLE(overrides.pitch ?? 0.02, PHYSICS.pitch.offset);
  buf.writeFloatLE(overrides.roll ?? 0.01, PHYSICS.roll.offset);
  buf.writeFloatLE(overrides.tc ?? 3, PHYSICS.tc.offset);
  buf.writeFloatLE(overrides.abs ?? 2, PHYSICS.abs.offset);
  buf.writeFloatLE(overrides.brakeBias ?? 0.58, PHYSICS.brakeBias.offset);
  // Tire temps
  buf.writeFloatLE(overrides.tyreTempFL ?? 85.0, PHYSICS.tyreTempFL.offset);
  buf.writeFloatLE(overrides.tyreTempFR ?? 86.0, PHYSICS.tyreTempFR.offset);
  buf.writeFloatLE(overrides.tyreTempRL ?? 90.0, PHYSICS.tyreTempRL.offset);
  buf.writeFloatLE(overrides.tyreTempRR ?? 91.0, PHYSICS.tyreTempRR.offset);
  // Tire core temps
  buf.writeFloatLE(85.0, PHYSICS.tyreCoreFL.offset);
  buf.writeFloatLE(86.0, PHYSICS.tyreCoreFR.offset);
  buf.writeFloatLE(90.0, PHYSICS.tyreCoreRL.offset);
  buf.writeFloatLE(91.0, PHYSICS.tyreCoreRR.offset);
  // Three-band surface temperatures
  buf.writeFloatLE(84.0, PHYSICS.tyreTempInnerFL.offset);
  buf.writeFloatLE(85.0, PHYSICS.tyreTempMiddleFL.offset);
  buf.writeFloatLE(86.0, PHYSICS.tyreTempOuterFL.offset);
  // Tire pressures (PSI)
  buf.writeFloatLE(27.5, PHYSICS.tyrePressureFL.offset);
  buf.writeFloatLE(27.6, PHYSICS.tyrePressureFR.offset);
  buf.writeFloatLE(27.3, PHYSICS.tyrePressureRL.offset);
  buf.writeFloatLE(27.4, PHYSICS.tyrePressureRR.offset);
  return buf;
}

/** Helper: create a minimal graphics buffer */
export function makeGraphicsBuf(overrides: Record<string, number> = {}): Buffer {
  const buf = Buffer.alloc(GRAPHICS.SIZE);
  buf.writeInt32LE(overrides.status ?? 2, GRAPHICS.status.offset);
  buf.writeInt32LE(overrides.session ?? 0, GRAPHICS.session.offset);
  buf.writeInt32LE(overrides.flag ?? 0, GRAPHICS.flag.offset);
  buf.writeInt32LE(overrides.completedLaps ?? 3, GRAPHICS.completedLaps.offset);
  buf.writeInt32LE(overrides.position ?? 1, GRAPHICS.position.offset);
  buf.writeInt32LE(overrides.iCurrentTime ?? 45000, GRAPHICS.iCurrentTime.offset);
  buf.writeInt32LE(overrides.iLastTime ?? 92345, GRAPHICS.iLastTime.offset);
  buf.writeInt32LE(overrides.iBestTime ?? 91234, GRAPHICS.iBestTime.offset);
  return buf;
}

/** Helper: create a minimal static buffer */
export function makeStaticBuf(overrides: { carModel?: string; track?: string; maxRpm?: number; maxFuel?: number } = {}): Buffer {
  const buf = Buffer.alloc(STATIC.SIZE);
  const carModel = overrides.carModel ?? "bmw_m4_gt3";
  buf.write(carModel, STATIC.carModel.offset, "utf16le");
  const track = overrides.track ?? "monza";
  buf.write(track, STATIC.track.offset, "utf16le");
  buf.writeInt32LE(overrides.maxRpm ?? 9000, STATIC.maxRpm.offset);
  buf.writeFloatLE(overrides.maxFuel ?? 120, STATIC.maxFuel.offset);
  return buf;
}

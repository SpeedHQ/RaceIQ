import { PHYSICS, GRAPHICS, STATIC } from "@raceiq/capture-formats/acc/structs";

type PhysicsField = Exclude<keyof typeof PHYSICS, "SIZE">;

const DEFAULT_PHYSICS_FLOATS: readonly (readonly [field: PhysicsField, value: number])[] = [
  ["gas", 0.8],
  ["brake", 0.0],
  ["fuel", 50.0],
  ["steerAngle", 0.1],
  ["speedKmh", 180.0],
  ["heading", 1.5],
  ["pitch", 0.02],
  ["roll", 0.01],
  ["tc", 3],
  ["abs", 2],
  ["brakeBias", 0.58],
  // Tire temps
  ["tyreTempFL", 85.0],
  ["tyreTempFR", 86.0],
  ["tyreTempRL", 90.0],
  ["tyreTempRR", 91.0],
  // Tire core temps
  ["tyreCoreFL", 85.0],
  ["tyreCoreFR", 86.0],
  ["tyreCoreRL", 90.0],
  ["tyreCoreRR", 91.0],
  // Three-band surface temperatures
  ["tyreTempInnerFL", 84.0],
  ["tyreTempMiddleFL", 85.0],
  ["tyreTempOuterFL", 86.0],
  // Tire pressures (PSI)
  ["tyrePressureFL", 27.5],
  ["tyrePressureFR", 27.6],
  ["tyrePressureRL", 27.3],
  ["tyrePressureRR", 27.4],
];

/** Helper: create a minimal physics buffer with given values */
export function makePhysicsBuf(overrides: Partial<Record<PhysicsField, number>> = {}): Buffer {
  const buf = Buffer.alloc(PHYSICS.SIZE);
  for (const [field, value] of DEFAULT_PHYSICS_FLOATS) buf.writeFloatLE(overrides[field] ?? value, PHYSICS[field].offset);
  buf.writeInt32LE(overrides.gear ?? 4, PHYSICS.gear.offset);
  buf.writeInt32LE(overrides.rpms ?? 7500, PHYSICS.rpms.offset);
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

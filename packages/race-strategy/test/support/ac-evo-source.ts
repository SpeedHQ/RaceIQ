import { createSocket } from "node:dgram";
import { ACEVO_CAR_LOCATION, ACEVO_STATUS, GRAPHICS_EVO, PHYSICS, SESSION_STATE, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { ACEVO_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { telemetryPace } from "@raceiq/e2e-support/server/telemetry-pace";

const FRAMES_PER_LAP = 120;
const FUEL_CAPACITY = 100;
const FUEL_PER_LAP = 2.4;
const LAP_MS = 90_000;

function writeCString(buffer: Buffer, offset: number, size: number, value: string): void {
  buffer.fill(0, offset, offset + size);
  buffer.write(value, offset, size - 1, "utf8");
}

function physicsPage(lap: number, frame: number, fuel: number): Buffer {
  const progress = frame / FRAMES_PER_LAP;
  const physics = Buffer.alloc(PHYSICS.SIZE);
  physics.writeInt32LE(lap * FRAMES_PER_LAP + frame, PHYSICS.packetId.offset);
  physics.writeFloatLE(Math.max(0, fuel), PHYSICS.fuel.offset);
  physics.writeFloatLE(180, PHYSICS.speedKmh.offset);
  physics.writeInt32LE(5, PHYSICS.gear.offset);
  physics.writeInt32LE(5_000, PHYSICS.rpms.offset);
  for (const field of [PHYSICS.tyreWearFL, PHYSICS.tyreWearFR, PHYSICS.tyreWearRL, PHYSICS.tyreWearRR]) {
    physics.writeFloatLE(Math.min(0.9, (lap + progress) * 0.02), field.offset);
  }
  for (const field of [PHYSICS.tyreCoreFL, PHYSICS.tyreCoreFR, PHYSICS.tyreCoreRL, PHYSICS.tyreCoreRR]) physics.writeFloatLE(90, field.offset);
  return physics;
}

function graphicsPage(lap: number, frame: number, durationSeconds: number): Buffer {
  const progress = frame / FRAMES_PER_LAP;
  const graphics = Buffer.alloc(GRAPHICS_EVO.SIZE);
  graphics.writeInt32LE(lap * FRAMES_PER_LAP + frame, GRAPHICS_EVO.packetId.offset);
  graphics.writeInt32LE(ACEVO_STATUS.AC_LIVE, GRAPHICS_EVO.status.offset);
  graphics.writeInt32LE(lap, GRAPHICS_EVO.total_lap_count.offset);
  graphics.writeInt32LE(lap === 0 ? 0 : LAP_MS, GRAPHICS_EVO.last_laptime_ms.offset);
  graphics.writeInt32LE(lap === 0 ? 0 : LAP_MS, GRAPHICS_EVO.best_laptime_ms.offset);
  graphics.writeFloatLE(progress, GRAPHICS_EVO.npos.offset);
  graphics.writeInt32LE(Math.round(progress * LAP_MS), GRAPHICS_EVO.current_lap_time_ms.offset);
  graphics.writeFloatLE((lap + progress) * 5.793, GRAPHICS_EVO.current_km.offset);
  graphics.writeFloatLE(FUEL_CAPACITY, GRAPHICS_EVO.max_fuel.offset);
  graphics.writeInt32LE(ACEVO_CAR_LOCATION.ACEVO_TRACK, GRAPHICS_EVO.car_location.offset);
  writeCString(graphics, GRAPHICS_EVO.car_model.offset, GRAPHICS_EVO.car_model.size, "ks_ferrari_296_gt3");
  const session = GRAPHICS_EVO.session_state_base.offset;
  writeCString(graphics, session + SESSION_STATE.phase_name, 33, "Session");
  graphics.writeInt32LE(Math.max(1, durationSeconds * 1000 - (lap + progress) * LAP_MS), session + SESSION_STATE.time_left_ms);
  graphics.writeInt32LE(lap + 1, session + SESSION_STATE.current_lap);
  graphics.writeFloatLE(5.793, session + SESSION_STATE.lap_length_km);
  return graphics;
}

/** A timed AC Evo race in the shared-memory capture envelope, sent over UDP and parsed like a real recording. */
export async function ingestAcEvoTimedRace(port: number, laps: number, durationSeconds: number): Promise<void> {
  const socket = createSocket("udp4");
  const staticData = Buffer.alloc(STATIC_EVO.SIZE);
  staticData.writeInt32LE(1, STATIC_EVO.session.offset);
  writeCString(staticData, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size, "Race");
  staticData.writeUInt8(1, STATIC_EVO.is_timed_race.offset);
  writeCString(staticData, STATIC_EVO.track.offset, STATIC_EVO.track.size, "monza");
  staticData.writeFloatLE(5_793, STATIC_EVO.track_length_m.offset);
  let fuel = FUEL_CAPACITY * 0.8;
  const pace = telemetryPace(2);
  try {
    for (let lap = 0; lap <= laps; lap++) {
      const frames = lap < laps ? FRAMES_PER_LAP : 1;
      for (let frame = 0; frame < frames; frame++) {
        const progress = frame / FRAMES_PER_LAP;
        const physics = physicsPage(lap, frame, fuel - progress * FUEL_PER_LAP);
        const graphics = graphicsPage(lap, frame, durationSeconds);
        const source = packTriplet(ACEVO_PACKED_MAGIC, 0, 0, physics, graphics, staticData);
        await new Promise<void>((accept, reject) => socket.send(source, port, "127.0.0.1", (error) => error ? reject(error) : accept()));
        await pace();
      }
      fuel -= FUEL_PER_LAP;
    }
  } finally {
    socket.close();
  }
}

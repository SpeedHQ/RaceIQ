import { createSocket } from "node:dgram";
import { ACEVO_CAR_LOCATION, ACEVO_STATUS, GRAPHICS_EVO, PHYSICS, SESSION_STATE, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { ACEVO_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { telemetryPace } from "@raceiq/e2e-support/server/telemetry-pace";

export interface AcEvoRaceOptions {
  /** Lap count at which driving stops; one boundary frame closes the last lap. */
  laps: number;
  /** Resume a running session at this completed-lap count instead of lap 0. */
  startLap?: number;
  sessionType?: "race" | "time_attack";
  /** Race distance in laps. Omit with `timed` for a timed race. */
  totalLaps?: number;
  timed?: { durationSeconds: number };
  fuelCapacity?: number;
  fuelPerLap?: number;
  lapSeconds?: number;
  /** Lap number, counted from 0, whose end-of-lap frame enters and leaves the pit lane. */
  pitAfterLap?: number;
}

const FRAMES_PER_LAP = 120;

function writeCString(buffer: Buffer, offset: number, size: number, value: string): void {
  buffer.fill(0, offset, offset + size);
  buffer.write(value, offset, size - 1, "utf8");
}

/** AC Evo's shared-memory capture envelope, sent over the production UDP source and parsed by the production AC Evo parser. */
export async function ingestAcEvoRace(port: number, options: AcEvoRaceOptions): Promise<void> {
  const socket = createSocket("udp4");
  const fuelCapacity = options.fuelCapacity ?? 100;
  const fuelPerLap = options.fuelPerLap ?? 2.4;
  const lapMs = Math.round((options.lapSeconds ?? 90) * 1000);
  const sessionType = options.sessionType ?? "race";
  const staticData = Buffer.alloc(STATIC_EVO.SIZE);
  staticData.writeInt32LE(sessionType === "race" ? 1 : 0, STATIC_EVO.session.offset);
  writeCString(staticData, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size, sessionType === "race" ? "Race" : "Time Attack");
  staticData.writeUInt8(options.timed ? 1 : 0, STATIC_EVO.is_timed_race.offset);
  writeCString(staticData, STATIC_EVO.track.offset, STATIC_EVO.track.size, "monza");
  staticData.writeFloatLE(5_793, STATIC_EVO.track_length_m.offset);
  const startLap = options.startLap ?? 0;
  let fuel = fuelCapacity * 0.8 - startLap * fuelPerLap;
  const pace = telemetryPace(2);
  try {
    for (let lap = startLap; lap <= options.laps; lap++) {
      const frames = lap < options.laps ? FRAMES_PER_LAP : 1;
      for (let frame = 0; frame < frames; frame++) {
        const progress = frame / FRAMES_PER_LAP;
        const inPitLane = options.pitAfterLap === lap && frame >= 80;
        const physics = Buffer.alloc(PHYSICS.SIZE);
        physics.writeInt32LE(lap * FRAMES_PER_LAP + frame, PHYSICS.packetId.offset);
        physics.writeFloatLE(Math.max(0, fuel - progress * fuelPerLap), PHYSICS.fuel.offset);
        physics.writeFloatLE(inPitLane ? 60 : 180, PHYSICS.speedKmh.offset);
        physics.writeInt32LE(5, PHYSICS.gear.offset);
        physics.writeInt32LE(5_000, PHYSICS.rpms.offset);
        for (const field of [PHYSICS.tyreWearFL, PHYSICS.tyreWearFR, PHYSICS.tyreWearRL, PHYSICS.tyreWearRR]) {
          physics.writeFloatLE(Math.min(0.9, (lap + progress) * 0.02), field.offset);
        }
        for (const field of [PHYSICS.tyreCoreFL, PHYSICS.tyreCoreFR, PHYSICS.tyreCoreRL, PHYSICS.tyreCoreRR]) physics.writeFloatLE(90, field.offset);
        const graphics = Buffer.alloc(GRAPHICS_EVO.SIZE);
        graphics.writeInt32LE(lap * FRAMES_PER_LAP + frame, GRAPHICS_EVO.packetId.offset);
        graphics.writeInt32LE(ACEVO_STATUS.AC_LIVE, GRAPHICS_EVO.status.offset);
        graphics.writeInt32LE(lap, GRAPHICS_EVO.total_lap_count.offset);
        graphics.writeInt32LE(lap === 0 ? 0 : lapMs, GRAPHICS_EVO.last_laptime_ms.offset);
        graphics.writeInt32LE(lap === 0 ? 0 : lapMs, GRAPHICS_EVO.best_laptime_ms.offset);
        graphics.writeFloatLE(progress, GRAPHICS_EVO.npos.offset);
        graphics.writeInt32LE(Math.round(progress * lapMs), GRAPHICS_EVO.current_lap_time_ms.offset);
        graphics.writeFloatLE((lap + progress) * 5.793, GRAPHICS_EVO.current_km.offset);
        graphics.writeFloatLE(fuelCapacity, GRAPHICS_EVO.max_fuel.offset);
        graphics.writeUInt8(inPitLane ? 1 : 0, GRAPHICS_EVO.is_in_pit_lane.offset);
        graphics.writeInt32LE(inPitLane ? ACEVO_CAR_LOCATION.ACEVO_PITLANE : ACEVO_CAR_LOCATION.ACEVO_TRACK, GRAPHICS_EVO.car_location.offset);
        writeCString(graphics, GRAPHICS_EVO.car_model.offset, GRAPHICS_EVO.car_model.size, "ks_ferrari_296_gt3");
        const session = GRAPHICS_EVO.session_state_base.offset;
        writeCString(graphics, session + SESSION_STATE.phase_name, 33, "Session");
        graphics.writeInt32LE(options.timed ? Math.max(1, (options.timed.durationSeconds * 1000) - (lap + progress) * lapMs) : 0, session + SESSION_STATE.time_left_ms);
        graphics.writeInt32LE(options.totalLaps ?? 0, session + SESSION_STATE.total_lap);
        graphics.writeInt32LE(lap + 1, session + SESSION_STATE.current_lap);
        graphics.writeFloatLE(5.793, session + SESSION_STATE.lap_length_km);
        const source = packTriplet(ACEVO_PACKED_MAGIC, 0, 0, physics, graphics, staticData);
        await new Promise<void>((accept, reject) => socket.send(source, port, "127.0.0.1", (error) => error ? reject(error) : accept()));
        await pace();
      }
      fuel -= fuelPerLap;
    }
  } finally {
    socket.close();
  }
}

import { createSocket, type Socket } from "node:dgram";
import { ACEVO_CAR_LOCATION, ACEVO_STATUS, GRAPHICS_EVO, PHYSICS, SESSION_STATE, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { ACEVO_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import type { ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";

const FRAME_MS = 16;
const TRACK_M = 5_793;
const LAP_S = 600;

type FrameAt = (elapsedS: number, frame: number, position: number) => Buffer;

const forzaFrame: FrameAt = (elapsedS, _frame, position) => {
  const angle = elapsedS / LAP_S * Math.PI * 2;
  const packet = Buffer.alloc(331);
  packet.writeInt32LE(1, 0);
  packet.writeUInt32LE(1_000 + Math.round(elapsedS * 1_000), 4);
  packet.writeFloatLE(8_000, 8);
  packet.writeFloatLE(800, 12);
  packet.writeFloatLE(5_000, 16);
  packet.writeInt32LE(639, 212);
  packet.writeInt32LE(3, 216);
  packet.writeInt32LE(800, 220);
  packet.writeInt32LE(1, 224);
  packet.writeInt32LE(8, 228);
  packet.writeFloatLE(Math.sin(angle) * 477, 232);
  packet.writeFloatLE(Math.cos(angle) * 477, 240);
  packet.writeFloatLE(50, 244);
  packet.writeFloatLE(0.8, 276);
  packet.writeFloatLE(elapsedS * 50, 280);
  packet.writeFloatLE(elapsedS, 292);
  packet.writeFloatLE(elapsedS, 296);
  packet.writeUInt16LE(1, 300);
  packet.writeUInt8(position, 302);
  packet.writeUInt8(180, 303);
  packet.writeUInt8(4, 307);
  packet.writeInt32LE(5, 327);
  return packet;
};

const acEvoStatic = Buffer.alloc(STATIC_EVO.SIZE);
acEvoStatic.writeInt32LE(1, STATIC_EVO.session.offset);
acEvoStatic.write("Race", STATIC_EVO.session_name.offset);
acEvoStatic.write("monza", STATIC_EVO.track.offset);
acEvoStatic.writeFloatLE(TRACK_M, STATIC_EVO.track_length_m.offset);

const acEvoFrame: FrameAt = (elapsedS, frame, position) => {
  const progress = elapsedS / LAP_S;
  const physics = Buffer.alloc(PHYSICS.SIZE);
  physics.writeInt32LE(frame, PHYSICS.packetId.offset);
  physics.writeFloatLE(60, PHYSICS.fuel.offset);
  physics.writeFloatLE(180, PHYSICS.speedKmh.offset);
  physics.writeInt32LE(5, PHYSICS.gear.offset);
  physics.writeInt32LE(5_000, PHYSICS.rpms.offset);
  const graphics = Buffer.alloc(GRAPHICS_EVO.SIZE);
  graphics.writeInt32LE(frame, GRAPHICS_EVO.packetId.offset);
  graphics.writeInt32LE(ACEVO_STATUS.AC_LIVE, GRAPHICS_EVO.status.offset);
  graphics.writeFloatLE(progress, GRAPHICS_EVO.npos.offset);
  graphics.writeInt32LE(Math.round(elapsedS * 1_000), GRAPHICS_EVO.current_lap_time_ms.offset);
  graphics.writeFloatLE(progress * TRACK_M / 1_000, GRAPHICS_EVO.current_km.offset);
  graphics.writeFloatLE(100, GRAPHICS_EVO.max_fuel.offset);
  // The game counts positions from 0.
  graphics.writeUInt32LE(position - 1, GRAPHICS_EVO.current_pos.offset);
  graphics.writeInt32LE(ACEVO_CAR_LOCATION.ACEVO_TRACK, GRAPHICS_EVO.car_location.offset);
  graphics.write("ks_ferrari_296_gt3", GRAPHICS_EVO.car_model.offset);
  const session = GRAPHICS_EVO.session_state_base.offset;
  graphics.write("Session", session + SESSION_STATE.phase_name);
  graphics.writeInt32LE(1_200_000 - Math.round(elapsedS * 1_000), session + SESSION_STATE.time_left_ms);
  graphics.writeInt32LE(1, session + SESSION_STATE.current_lap);
  graphics.writeFloatLE(TRACK_M / 1_000, session + SESSION_STATE.lap_length_km);
  return packTriplet(ACEVO_PACKED_MAGIC, 0, 0, physics, graphics, acEvoStatic);
};

const FRAMES: Record<ScreenStandingsGame, FrameAt> = { "fm-2023": forzaFrame, "ac-evo": acEvoFrame };

/** Drives the first lap of a race in one position, as the game would report it, until it is closed. */
export class LiveRace {
  private readonly socket: Socket = createSocket("udp4");
  private readonly timer: NodeJS.Timeout;

  constructor(gameId: ScreenStandingsGame, position: number, udpPort: number) {
    const startedAt = performance.now();
    let frame = 0;
    this.timer = setInterval(() => {
      this.socket.send(FRAMES[gameId]((performance.now() - startedAt) / 1_000, frame++, position), udpPort, "127.0.0.1");
    }, FRAME_MS);
  }

  close(): void {
    clearInterval(this.timer);
    this.socket.close();
  }
}

import { mkdtemp, readFile, readdir, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRaceRoomDumpFramesFromBuffer } from "@raceiq/capture-formats/raceroom/dump";
import { expect, test } from "bun:test";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";
import { decodeGenericSparseFrame } from "@raceiq/capture-formats/session/generic-sparse";
import { raceRoomAdapter, raceRoomCars } from "@raceiq/game-raceroom-metadata/index";
import { encodeRaceRoomFrame, decodeRaceRoomFrame } from "../../src/frame";
import { snapshot } from "../snapshot";
import { normalizeRaceRoomFrame, R3E } from "../../src/normalizer";

const timestamp = 1_760_000_000_000;

test("normalizes native units and uses official car and layout IDs", () => {
  const bytes = snapshot(2, 0.5);
  const frame = encodeRaceRoomFrame(bytes, timestamp, 1);
  const packet = normalizeRaceRoomFrame(frame)!;
  expect(packet.TimestampMS).toBe(timestamp);
  expect(packet.LapNumber).toBe(3);
  expect(packet.CurrentLap).toBe(30);
  expect(packet.DistanceTraveled).toBe(7500);
  expect(packet.CurrentEngineRpm).toBeCloseTo(6000, 2);
  expect(packet.Accel).toBe(128);
  expect(packet.raceroom?.deltaToBestSeconds).toBe(-0.25);
  expect(raceRoomAdapter.carClassNames?.[10977]).toBe("Mazda MX-5 Cup");
  expect(raceRoomCars.find(car => car.id === "10914")?.category).toBe("Mazda MX-5 Cup");
  expect(raceRoomAdapter.getCarName(packet.carId)).toBe("Aquila CR1 Sports GT");
  expect(raceRoomAdapter.getTrackName(packet.trackId)).toBe("RaceRoom Raceway - Grand Prix");
  bytes.writeInt32LE(1, R3E.game_in_replay);
  expect(normalizeRaceRoomFrame(encodeRaceRoomFrame(bytes, timestamp, 1))).toBeNull();
});

test("emits canonical positions and yaw while preserving native right-positive steering", () => {
  const memory = snapshot();
  memory.writeDoubleLE(12.5, R3E.player_position);
  memory.writeDoubleLE(3.25, R3E.player_position + 8);
  memory.writeDoubleLE(45.5, R3E.player_position + 16);
  memory.writeFloatLE(0.7, R3E.car_orientation + 4);
  memory.writeFloatLE(0.5, R3E.steer_input_raw);
  const packet = normalizeRaceRoomFrame(encodeRaceRoomFrame(memory, timestamp, 1))!;
  expect(packet.PositionX).toBe(12.5);
  expect(packet.PositionY).toBe(3.25);
  expect(packet.PositionZ).toBe(-45.5);
  expect(packet.Yaw).toBeCloseTo(-0.7, 6);
  expect(packet.Steer).toBe(64);
  expect(raceRoomAdapter.steeringCenter).toBe(0);
  expect(raceRoomAdapter.steeringRange).toBe(254);
});

test("matches independent Brands Hatch Indy corner direction evidence", () => {
  // Six synthetic samples from verified native telemetry evidence.
  // Progress windows: Paddock 0.1298–0.1701, Druids 0.3001–0.3501,
  // Graham Hill 0.4200–0.4701. Path headings use centered position tangents
  // across 12 native records on each side, after reflecting native Z; they do
  // not use RaceRoom normalization. Turn names/directions follow the checked-in
  // brands-hatch-indy.json guide.
  const turns = [
    {
      name: "Paddock Hill", direction: "right" as const,
      entry: { nativeX: 519.335838994292, nativeZ: 306.8555682464046, nativeSteer: 0.11729609966278076, nativeYaw: -1.3657042980194092, expectedYaw: 1.3657042980194092, pathYaw: 1.3902074867037648, expectedSteer: 15 },
      exit:  { nativeX: 583.5032172286741, nativeZ: 267.9083825643713, nativeSteer: 0.37248799204826355, nativeYaw: -0.5305486917495728, expectedYaw: 0.5305486917495728, pathYaw: 0.6116185568341096, expectedSteer: 47 },
    },
    {
      name: "Druids", direction: "right" as const,
      entry: { nativeX: 594.2374447125196, nativeZ: 17.204563383584055, nativeSteer: 0.143389031291008, nativeYaw: 0.19033993780612946, expectedYaw: -0.19033993780612946, pathYaw: -0.19503575335129195, expectedSteer: 18 },
      exit:  { nativeX: 527.8472044849948, nativeZ: 6.63283922842056, nativeSteer: 0.18123140931129456, nativeYaw: 2.6547954082489014, expectedYaw: -2.6547954082489014, pathYaw: -2.668144471938308, expectedSteer: 23 },
    },
    {
      name: "Graham Hill", direction: "left" as const,
      entry: { nativeX: 515.819945778943, nativeZ: 141.03654716558324, nativeSteer: -0.0637064129114151, nativeYaw: 2.944376230239868, expectedYaw: -2.944376230239868, pathYaw: -2.957653971974212, expectedSteer: -8 },
      exit:  { nativeX: 458.84230237869065, nativeZ: 209.36887237983632, nativeSteer: -0.10926985740661621, nativeYaw: 1.6391308307647705, expectedYaw: -1.6391308307647705, pathYaw: -1.639664594688683, expectedSteer: -14 },
    },
  ];
  const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
  for (const turn of turns) {
    const packetFor = (point: typeof turn.entry) => {
      const memory = snapshot();
      memory.writeDoubleLE(point.nativeX, R3E.player_position);
      memory.writeDoubleLE(point.nativeZ, R3E.player_position + 16);
      memory.writeFloatLE(point.nativeYaw, R3E.car_orientation + 4);
      memory.writeFloatLE(point.nativeSteer, R3E.steer_input_raw);
      return normalizeRaceRoomFrame(encodeRaceRoomFrame(memory, timestamp, 1))!;
    };
    const entry = packetFor(turn.entry);
    const exit = packetFor(turn.exit);
    expect(entry.PositionX).toBe(turn.entry.nativeX);
    expect(entry.PositionZ).toBe(-turn.entry.nativeZ);
    expect(exit.PositionX).toBe(turn.exit.nativeX);
    expect(exit.PositionZ).toBe(-turn.exit.nativeZ);
    expect(entry.Yaw).toBeCloseTo(turn.entry.expectedYaw, 5);
    expect(exit.Yaw).toBeCloseTo(turn.exit.expectedYaw, 5);
    expect(Math.abs(wrap(entry.Yaw - turn.entry.pathYaw))).toBeLessThan(0.12);
    expect(Math.abs(wrap(exit.Yaw - turn.exit.pathYaw))).toBeLessThan(0.12);
    expect(entry.Steer).toBe(turn.entry.expectedSteer);
    expect(exit.Steer).toBe(turn.exit.expectedSteer);

    const pathTurn = wrap(turn.exit.pathYaw - turn.entry.pathYaw);
    expect(turn.direction === "right" ? pathTurn : -pathTurn).toBeLessThan(0);
    expect(turn.direction === "right" ? entry.Steer > 0 && exit.Steer > 0 : entry.Steer < 0 && exit.Steer < 0).toBe(true);
  }
});

test("converts RaceRoom remaining tire wear to consumed wear for all four wheels", () => {
  const memory = snapshot();
  [1, 0.25, 0, -1].forEach((wear, index) => memory.writeFloatLE(wear, R3E.tire_wear + 4 * index));
  const packet = normalizeRaceRoomFrame(encodeRaceRoomFrame(memory, timestamp, 1))!;
  expect(packet.TireWearFL).toBe(0);
  expect(packet.TireWearFR).toBeCloseTo(0.75, 6);
  expect(packet.TireWearRL).toBe(1);
  expect(packet.TireWearRR).toBeNaN();

  const newTires = snapshot();
  for (let index = 0; index < 4; index++) newTires.writeFloatLE(1, R3E.tire_wear + 4 * index);
  const newTirePacket = normalizeRaceRoomFrame(encodeRaceRoomFrame(newTires, timestamp, 1))!;
  expect([newTirePacket.TireWearFL, newTirePacket.TireWearFR, newTirePacket.TireWearRL, newTirePacket.TireWearRR])
    .toEqual([0, 0, 0, 0]);
});

test("uses local acceleration in m/s² and converts rearward local Z without guessing X or angular velocity signs", () => {
  const memory = snapshot();
  memory.writeDoubleLE(99, 296);
  memory.writeDoubleLE(88, 304);
  memory.writeDoubleLE(77, 312);
  memory.writeDoubleLE(-1, R3E.player_local_acceleration);
  memory.writeDoubleLE(9.81, R3E.player_local_acceleration + 8);
  memory.writeDoubleLE(-4, R3E.player_local_acceleration + 16);
  memory.writeDoubleLE(1.5, R3E.player_local_velocity);
  memory.writeDoubleLE(0.25, R3E.player_local_velocity + 8);
  memory.writeDoubleLE(-10, R3E.player_local_velocity + 16);
  memory.writeDoubleLE(0.1, R3E.player_local_angular_velocity);
  memory.writeDoubleLE(0.2, R3E.player_local_angular_velocity + 8);
  memory.writeDoubleLE(0.3, R3E.player_local_angular_velocity + 16);
  const packet = normalizeRaceRoomFrame(encodeRaceRoomFrame(memory, timestamp, 1))!;
  expect(packet.AccelerationX).toBe(-1);
  expect(packet.AccelerationY).toBe(9.81);
  expect(packet.AccelerationZ).toBe(4);
  expect(packet.VelocityX).toBe(1.5);
  expect(packet.VelocityY).toBe(0.25);
  expect(packet.VelocityZ).toBe(10);
  expect(packet.AngularVelocityX).toBe(0.1);
  expect(packet.AngularVelocityY).toBe(0.2);
  expect(packet.AngularVelocityZ).toBe(0.3);
});

test("maps RaceRoom unavailable sentinels to NaN while preserving genuine zero readings", () => {
  const unavailable = snapshot();
  const brakeOffsets = [0, 16, 32, 48];
  for (let index = 0; index < 4; index++) {
    unavailable.writeFloatLE(-1, R3E.tire_temp + 24 * index + 4);
    unavailable.writeFloatLE(-1, R3E.brake_temp + brakeOffsets[index]!);
    unavailable.writeFloatLE(-1, R3E.tire_pressure + 4 * index);
  }
  unavailable.writeFloatLE(-1, R3E.fuel_left);
  unavailable.writeFloatLE(-1, R3E.fuel_capacity);
  const packet = normalizeRaceRoomFrame(encodeRaceRoomFrame(unavailable, timestamp, 1))!;
  expect([packet.TireTempFL, packet.TireTempFR, packet.TireTempRL, packet.TireTempRR].every(Number.isNaN)).toBe(true);
  expect([packet.BrakeTempFrontLeft, packet.BrakeTempFrontRight, packet.BrakeTempRearLeft, packet.BrakeTempRearRight].every(Number.isNaN)).toBe(true);
  expect([packet.TirePressureFrontLeft, packet.TirePressureFrontRight, packet.TirePressureRearLeft, packet.TirePressureRearRight].every(Number.isNaN)).toBe(true);
  expect(packet.Fuel).toBeNaN();
  expect(packet.FuelCapacity).toBeNaN();

  const zeros = snapshot();
  for (let index = 0; index < 4; index++) {
    zeros.writeFloatLE(0, R3E.tire_temp + 24 * index + 4);
    zeros.writeFloatLE(0, R3E.brake_temp + brakeOffsets[index]!);
    zeros.writeFloatLE(0, R3E.tire_pressure + 4 * index);
    zeros.writeFloatLE(0, R3E.tire_wear + 4 * index);
  }
  zeros.writeFloatLE(0, R3E.fuel_left);
  zeros.writeFloatLE(0, R3E.fuel_capacity);
  const zeroPacket = normalizeRaceRoomFrame(encodeRaceRoomFrame(zeros, timestamp, 1))!;
  expect([zeroPacket.TireTempFL, zeroPacket.TireTempFR, zeroPacket.TireTempRL, zeroPacket.TireTempRR].every(value => value === 0)).toBe(true);
  expect([zeroPacket.BrakeTempFrontLeft, zeroPacket.BrakeTempFrontRight, zeroPacket.BrakeTempRearLeft, zeroPacket.BrakeTempRearRight].every(value => value === 0)).toBe(true);
  expect([zeroPacket.TirePressureFrontLeft, zeroPacket.TirePressureFrontRight, zeroPacket.TirePressureRearLeft, zeroPacket.TirePressureRearRight].every(value => value === 0)).toBe(true);
  expect([zeroPacket.TireWearFL, zeroPacket.TireWearFR, zeroPacket.TireWearRL, zeroPacket.TireWearRR].every(value => value === 1)).toBe(true);
  expect(zeroPacket.Fuel).toBe(0);
  expect(zeroPacket.FuelCapacity).toBe(0);
});

test("sparse recording restores source bytes and capture time exactly", () => {
  const first = encodeRaceRoomFrame(snapshot(), timestamp, 1);
  const second = encodeRaceRoomFrame(snapshot(0, 0.1), timestamp + 16, 1);
  const encoder = new SparseCaptureEncoder("raceroom");
  expect(encoder.encode(first, 0)).toEqual(first);
  const compressed = encoder.encode(second, first.length + 12);
  expect(compressed.length).toBeLessThan(second.length);
  const restored = decodeGenericSparseFrame(compressed, first);
  expect(restored.equals(second)).toBe(true);
  expect(decodeRaceRoomFrame(restored)?.timestampMs).toBe(timestamp + 16);
  encoder.requestCheckpoint();
  expect(encoder.encode(second, first.length * 2)).toEqual(second);
});

test("live polling ignores duplicates and pause, finalizes on menu, and resumes under a new identity", async () => {
  const { RaceRoomTelemetrySource } = await import("../../src/source");
  let memory = snapshot();
  let stops = 0;
  let finishes = 0;
  const sessions: (string | undefined)[] = [];
  const tracks: string[] = [];
  const source = new RaceRoomTelemetrySource({
    reader: { readLatest: () => Buffer.from(memory), stop: () => { stops++; }, disconnect: () => {} },
    dispatch: async packet => { sessions.push(packet.sessionUID); },
    finish: async () => { finishes++; },
    registerTrack: async id => { tracks.push(id); },
  });
  await source.pollOnce();
  await source.pollOnce();
  memory = snapshot(0, 0.1);
  memory.writeInt32LE(1, R3E.game_paused);
  await source.pollOnce();
  expect(finishes).toBe(0);
  memory.writeInt32LE(1, R3E.game_in_menus);
  await source.pollOnce();
  memory = snapshot();
  await source.pollOnce();
  expect(sessions).toHaveLength(2);
  expect(sessions[0]).not.toBe(sessions[1]);
  expect(tracks).toEqual(["263"]);
  await source.stop();
  expect(finishes).toBe(2);
  expect(stops).toBe(1);
});


test("dump shutdown saves exact menu, garage, lap and session snapshots with a finalized count", async () => {
  const { RaceRoomTelemetrySource } = await import("../../src/source");
  const directory = await mkdtemp(join(tmpdir(), "raceiq-raceroom-dump-"));
  const menu = snapshot();
  menu.writeInt32LE(1, R3E.game_in_menus);
  const garage = snapshot();
  garage.writeInt32LE(1, 36); // r3e_shared.game_player_in_garage
  const practice = snapshot(0, 0.5);
  const lap = snapshot(1, 0);
  const qualifying = snapshot();
  qualifying.writeInt32LE(1, R3E.session_type);
  const expected = [menu, garage, practice, lap, qualifying, menu];
  let memory: Buffer | null = null;
  const source = new RaceRoomTelemetrySource({
    dump: true,
    dumpDirectory: directory,
    reader: { readLatest: () => memory, stop: () => {}, disconnect: () => {} },
    dispatch: async () => {},
    finish: async () => {},
  });
  try {
    source.start();
    for (const frame of expected) {
      memory = frame;
      await source.pollOnce();
    }
    await source.stop();
    const files = await readdir(directory);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^raceroom-.*\.riqdump$/);
    const bytes = await readFile(join(directory, files[0]!));
    const records = [...readRaceRoomDumpFramesFromBuffer(bytes)].map(frame => ({ frame, frameTimeMs: frame.readDoubleLE(8) }));
    expect(bytes.readUInt32LE(12)).toBe(expected.length);
    expect(records.map(record => decodeRaceRoomFrame(record.frame)?.memory)).toEqual(expected);
    expect(records.every(record => record.frameTimeMs === decodeRaceRoomFrame(record.frame)?.timestampMs)).toBe(true);
    expect(records.map(record => normalizeRaceRoomFrame(record.frame)?.raceroom?.sessionType)).toEqual([
      undefined, "practice", "practice", "practice", "qualifying", undefined,
    ]);
  } finally {
    await source.stop();
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  }
});

test("RaceRoom gear distinguishes unavailable from reverse, neutral and forward", () => {
  for (const [native, expected] of [[-2, NaN], [-1, 0], [0, 11], [1, 1], [6, 6]] as const) {
    const bytes = snapshot();
    bytes.writeInt32LE(native, R3E.gear);
    expect(normalizeRaceRoomFrame(encodeRaceRoomFrame(bytes, timestamp, 1))?.Gear).toBe(expected);
  }
});

test("RaceRoom preserves layout 2520 and displays Indy once", () => {
  const memory = snapshot();
  memory.fill(0, R3E.track_name, R3E.track_name + 64);
  memory.fill(0, R3E.layout_name, R3E.layout_name + 64);
  memory.write("Brands Hatch Circuit - Indy", R3E.track_name);
  memory.write("Indy", R3E.layout_name);
  memory.writeInt32LE(2520, R3E.layout_id);
  const packet = normalizeRaceRoomFrame(encodeRaceRoomFrame(memory, timestamp, 1))!;
  expect(packet.trackId).toBe("2520");
  expect(packet.raceroom?.trackName).toBe("Brands Hatch Circuit - Indy");
  expect(raceRoomAdapter.getTrackName("2520")).toBe("Brands Hatch Circuit - Indy");
  expect(raceRoomAdapter.steeringRange / 2).toBe(127);
});

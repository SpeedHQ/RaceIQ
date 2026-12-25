import { describe, expect, test } from "bun:test";
import { GRAPHICS_EVO, PHYSICS } from "@raceiq/capture-formats/ac-evo/structs";
import { calibratePlayerSlot, createPlayerSlotState } from "../../src/player-slot";

const ACTIVE_CARS = 8;
const physics = Buffer.alloc(PHYSICS.velocityZ.offset + 8);
const graphics = Buffer.alloc(GRAPHICS_EVO.car_coordinates_base.offset + 60 * 12);

function setCar(slot: number, x: number, z: number) {
  graphics.writeFloatLE(x, GRAPHICS_EVO.car_coordinates_base.offset + slot * 12);
  graphics.writeFloatLE(z, GRAPHICS_EVO.car_coordinates_base.offset + slot * 12 + 8);
}

function setVelocity(speedKmh: number, vx: number, vz: number) {
  physics.writeFloatLE(speedKmh, PHYSICS.speedKmh.offset);
  physics.writeFloatLE(vx, PHYSICS.velocityX.offset);
  physics.writeFloatLE(vz, PHYSICS.velocityZ.offset);
}

function park() {
  for (let slot = 0; slot < ACTIVE_CARS; slot++) setCar(slot, 500 + slot * 10, 500);
}

describe("calibratePlayerSlot", () => {
  test("parallel car on straight never wins; locks to player after corner", () => {
    const state = createPlayerSlotState();
    park();
    let px = 100, pz = 100, ox = 100, oz = 105;
    for (let frame = 0; frame < 150; frame++) {
      px += 1; ox += 1;
      setCar(3, px, pz);
      setCar(0, ox, oz);
      setVelocity(100, 1, 0);
      calibratePlayerSlot(physics, graphics, state, ACTIVE_CARS);
      expect(state.slot).not.toBe(0);
    }
    expect(state.slot).toBe(-1);
    for (let frame = 0; frame < 150; frame++) {
      const angle = Math.min(frame, 60) * 0.03;
      const vx = Math.cos(angle), vz = Math.sin(angle);
      px += vx; pz += vz; ox += 1;
      setCar(3, px, pz);
      setCar(0, ox, oz);
      setVelocity(100, vx, vz);
      calibratePlayerSlot(physics, graphics, state, ACTIVE_CARS);
      expect(state.slot).not.toBe(0);
    }
    expect(state.slot).toBe(3);
  });

  test("switches after reshuffle to a new slot", () => {
    const state = createPlayerSlotState();
    park();
    let px = 100, pz = 100, angle = 0;
    const drive = (slot: number, frames: number) => {
      for (let frame = 0; frame < frames; frame++) {
        angle += 0.02;
        const vx = Math.cos(angle), vz = Math.sin(angle);
        px += vx; pz += vz;
        setCar(slot, px, pz);
        setVelocity(100, vx, vz);
        calibratePlayerSlot(physics, graphics, state, ACTIVE_CARS);
      }
    };
    drive(3, 150);
    expect(state.slot).toBe(3);
    setCar(3, 900, 900);
    drive(5, 150);
    expect(state.slot).toBe(5);
  });

  test("a single car is the player even while stationary", () => {
    const state = createPlayerSlotState();
    setVelocity(0, 0, 0);
    calibratePlayerSlot(physics, graphics, state, 1);
    expect(state.slot).toBe(0);
  });

  test("slow or stationary frames do not lock", () => {
    const state = createPlayerSlotState();
    park();
    let x = 100;
    for (let frame = 0; frame < 300; frame++) {
      x += 0.1;
      setCar(2, x, 100);
      setVelocity(10, 1, 0);
      calibratePlayerSlot(physics, graphics, state, ACTIVE_CARS);
    }
    expect(state.slot).toBe(-1);
  });

  test("identifies a parked player from the per-slot car-ID table without any motion", () => {
    const page = Buffer.alloc(GRAPHICS_EVO.MAPPED_SIZE);
    const setIds = (offset: number, a: bigint, b: bigint) => {
      page.writeBigUInt64LE(a, offset);
      page.writeBigUInt64LE(b, offset + 8);
    };
    for (let slot = 0; slot < ACTIVE_CARS; slot++) setIds(GRAPHICS_EVO.car_ids_base.offset + slot * 16, BigInt(slot + 1), BigInt(slot + 100));
    setIds(GRAPHICS_EVO.player_car_id_a.offset, 6n, 105n);
    setVelocity(0, 0, 0);
    const state = createPlayerSlotState();
    calibratePlayerSlot(physics, page, state, ACTIVE_CARS);
    expect(state.slot).toBe(5);
  });
});

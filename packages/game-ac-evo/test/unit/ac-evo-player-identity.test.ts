import { describe, expect, test } from "bun:test";
import { GRAPHICS_EVO, PHYSICS, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import {
  captureAcEvoParserCheckpoint,
  createAcEvoParserCache,
  parseAcEvoBuffers,
  restoreAcEvoParserCheckpoint,
} from "../../src/parser";

function frame(activeCars: number, slots: readonly [bigint, bigint][], player: [bigint, bigint]) {
  const physics = Buffer.alloc(PHYSICS.SIZE);
  const graphics = Buffer.alloc(GRAPHICS_EVO.MAPPED_SIZE);
  const staticData = Buffer.alloc(STATIC_EVO.SIZE);
  graphics.writeInt32LE(20, GRAPHICS_EVO.status.offset);
  graphics.writeUInt8(activeCars, GRAPHICS_EVO.active_cars.offset);
  graphics.writeBigUInt64LE(player[0], GRAPHICS_EVO.player_car_id_a.offset);
  graphics.writeBigUInt64LE(player[1], GRAPHICS_EVO.player_car_id_b.offset);
  slots.forEach(([idA, idB], slot) => {
    graphics.writeBigUInt64LE(idA, GRAPHICS_EVO.car_ids_base.offset + slot * 16);
    graphics.writeBigUInt64LE(idB, GRAPHICS_EVO.car_ids_base.offset + slot * 16 + 8);
    graphics.writeFloatLE(slot * 10, GRAPHICS_EVO.car_coordinates_base.offset + slot * 12);
    graphics.writeFloatLE(slot * 10, GRAPHICS_EVO.car_coordinates_base.offset + slot * 12 + 8);
  });
  return { physics, graphics, staticData };
}

describe("AC Evo stable player identities", () => {
  test("keeps car index and car number per player ID across slot reshuffles", () => {
    const cache = createAcEvoParserCache();
    const a: [bigint, bigint] = [11n, 101n];
    const b: [bigint, bigint] = [22n, 202n];
    const c: [bigint, bigint] = [33n, 303n];
    const first = frame(3, [a, b, c], b);
    const packet1 = parseAcEvoBuffers(first.physics, first.graphics, first.staticData, cache)!;
    const ext1 = packet1.acc!.acEvo!;
    expect(ext1.playerSlot).toBeUndefined();
    expect(ext1.playerCarIndex).toBe(ext1.competitorCarIndexes![1]);
    expect(ext1.competitorCarNumbers).toEqual(["1", "2", "3"]);

    const second = frame(3, [b, c, a], b);
    const packet2 = parseAcEvoBuffers(second.physics, second.graphics, second.staticData, cache)!;
    const ext2 = packet2.acc!.acEvo!;
    expect(ext2.playerCarIndex).toBe(ext1.playerCarIndex);
    expect(ext2.competitorCarIndexes).toEqual([
      ext1.competitorCarIndexes![1],
      ext1.competitorCarIndexes![2],
      ext1.competitorCarIndexes![0],
    ]);
    expect(ext2.competitorCarNumbers).toEqual(["2", "3", "1"]);
  });

  test("derives the same car index for a player ID in a fresh parser cache", () => {
    const player: [bigint, bigint] = [22n, 202n];
    const firstFrame = frame(1, [player], player);
    const first = parseAcEvoBuffers(
      firstFrame.physics,
      firstFrame.graphics,
      firstFrame.staticData,
      createAcEvoParserCache(),
    )!;
    const freshCache = createAcEvoParserCache();
    const second = parseAcEvoBuffers(
      firstFrame.physics,
      firstFrame.graphics,
      firstFrame.staticData,
      freshCache,
    )!;
    expect(second.acc!.acEvo!.playerCarIndex).toBe(first.acc!.acEvo!.playerCarIndex);
  });

  test("keeps assigned car numbers across parser checkpoints", () => {
    const cache = createAcEvoParserCache();
    const a: [bigint, bigint] = [11n, 101n];
    const b: [bigint, bigint] = [22n, 202n];
    const c: [bigint, bigint] = [33n, 303n];
    const initial = frame(2, [a, b], b);
    parseAcEvoBuffers(initial.physics, initial.graphics, initial.staticData, cache);
    const restored = restoreAcEvoParserCheckpoint(captureAcEvoParserCheckpoint(cache));
    const next = frame(3, [a, b, c], b);
    const packet = parseAcEvoBuffers(next.physics, next.graphics, next.staticData, restored)!;
    expect(packet.acc!.acEvo!.competitorCarNumbers).toEqual(["1", "2", "3"]);
  });

  test("falls back to calibrated slot when the page lacks the car-ID table", () => {
    const physics = Buffer.alloc(PHYSICS.SIZE);
    const graphics = Buffer.alloc(GRAPHICS_EVO.SIZE);
    const staticData = Buffer.alloc(STATIC_EVO.SIZE);
    graphics.writeInt32LE(20, GRAPHICS_EVO.status.offset);
    graphics.writeUInt8(1, GRAPHICS_EVO.active_cars.offset);
    const packet = parseAcEvoBuffers(physics, graphics, staticData, createAcEvoParserCache())!;
    const ext = packet.acc!.acEvo!;
    expect(ext.playerSlot).toBe(0);
    expect(ext.playerCarIndex).toBeUndefined();
    expect(ext.competitorCarIndexes).toBeUndefined();
    expect(ext.competitorCarNumbers).toBeUndefined();
  });
});

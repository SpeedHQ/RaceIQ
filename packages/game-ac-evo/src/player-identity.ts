import { GRAPHICS_EVO } from "@raceiq/capture-formats/ac-evo/structs";

const MAX_CAR_SLOTS = 60;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export interface AcEvoPlayerIdentityState {
  numbers: Map<string, number>;
  nextNumber: number;
}

export function createAcEvoPlayerIdentityState(): AcEvoPlayerIdentityState {
  return { numbers: new Map(), nextNumber: 1 };
}

function hashCarId(idA: bigint, idB: bigint): number {
  let hash = FNV_OFFSET;
  for (const value of [idA, idB]) {
    for (let shift = 0n; shift < 64n; shift += 8n) {
      hash ^= Number((value >> shift) & 0xffn);
      hash = Math.imul(hash, FNV_PRIME) >>> 0;
    }
  }
  return hash & 0x7fffffff;
}

function carIdKey(idA: bigint, idB: bigint): string {
  return `${idA}:${idB}`;
}

export interface AcEvoPlayerIdentities {
  playerCarIndex?: number;
  competitorCarIndexes: number[];
  competitorCarNumbers: string[];
}

export function readAcEvoPlayerIdentities(
  graphicsBuf: Buffer,
  slotCount: number,
  state: AcEvoPlayerIdentityState,
): AcEvoPlayerIdentities | null {
  const count = Math.min(Math.max(slotCount, 0), MAX_CAR_SLOTS);
  if (count === 0) return null;
  const idBase = GRAPHICS_EVO.car_ids_base.offset;
  if (graphicsBuf.length < idBase + count * 16) return null;

  const slots: { idA: bigint; idB: bigint }[] = [];
  for (let slot = 0; slot < count; slot += 1) {
    const idA = graphicsBuf.readBigUInt64LE(idBase + slot * 16);
    const idB = graphicsBuf.readBigUInt64LE(idBase + slot * 16 + 8);
    if (idA === 0n && idB === 0n) return null;
    slots.push({ idA, idB });
  }

  const competitorCarIndexes: number[] = [];
  const competitorCarNumbers: string[] = [];
  for (const slot of slots) {
    const key = carIdKey(slot.idA, slot.idB);
    let number = state.numbers.get(key);
    if (number === undefined) {
      number = state.nextNumber;
      state.nextNumber += 1;
      state.numbers.set(key, number);
    }
    competitorCarIndexes.push(hashCarId(slot.idA, slot.idB));
    competitorCarNumbers.push(String(number));
  }

  const playerIdA = graphicsBuf.readBigUInt64LE(GRAPHICS_EVO.player_car_id_a.offset);
  const playerIdB = graphicsBuf.readBigUInt64LE(GRAPHICS_EVO.player_car_id_b.offset);
  let playerCarIndex: number | undefined;
  if (playerIdA !== 0n || playerIdB !== 0n) {
    const playerKey = carIdKey(playerIdA, playerIdB);
    const playerSlot = slots.findIndex((slot) => carIdKey(slot.idA, slot.idB) === playerKey);
    if (playerSlot >= 0) playerCarIndex = competitorCarIndexes[playerSlot];
  }

  return {
    ...(playerCarIndex !== undefined ? { playerCarIndex } : {}),
    competitorCarIndexes,
    competitorCarNumbers,
  };
}

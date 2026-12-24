import { GRAPHICS_EVO, PHYSICS } from "@raceiq/capture-formats/ac-evo/structs";

const CALIBRATION_FRAMES = 60;
const SPEED_THRESHOLD_KMH = 20;
const MAX_CAR_SLOTS = 60;
const MIN_DELTA_M = 0.01;
const SCORE_ALPHA = 0.05;
const LOCK_MARGIN = 0.05;
const SWITCH_MARGIN = 0.15;

export interface PlayerSlotState {
  /** Locked player slot (-1 = not yet identified). */
  slot: number;
  /** Per-slot decaying direction-agreement scores. */
  scores: Float32Array;
  scoredFrames: number;
  /** Previous coordinates per slot [slot * 3 + xyz]. */
  previousCoordinates: Float32Array;
}

export function createPlayerSlotState(): PlayerSlotState {
  return {
    slot: -1,
    scores: new Float32Array(MAX_CAR_SLOTS),
    scoredFrames: 0,
    previousCoordinates: new Float32Array(MAX_CAR_SLOTS * 3),
  };
}

/** The slot whose car ID matches the player's; -1 when the page predates the car-ID table. */
function slotWithPlayerCarId(graphicsBuf: Buffer, slotCount: number): number {
  const idBase = GRAPHICS_EVO.car_ids_base.offset;
  if (graphicsBuf.length < idBase + slotCount * 16) return -1;
  const playerIdA = graphicsBuf.readBigUInt64LE(GRAPHICS_EVO.player_car_id_a.offset);
  const playerIdB = graphicsBuf.readBigUInt64LE(GRAPHICS_EVO.player_car_id_b.offset);
  if (playerIdA === 0n && playerIdB === 0n) return -1;
  for (let slot = 0; slot < slotCount; slot++) {
    if (graphicsBuf.readBigUInt64LE(idBase + slot * 16) === playerIdA
      && graphicsBuf.readBigUInt64LE(idBase + slot * 16 + 8) === playerIdB) return slot;
  }
  return -1;
}

/**
 * Identify which car slot is the player's. AC Evo 0.10 publishes a car ID per
 * slot, which is matched against the player's car ID. Pages without that table
 * fall back to correlating physics velocity direction with per-slot coordinate
 * deltas: scores are an exponential moving average of direction agreement, so
 * cornering separates cars that tie on straights and the average gives switching
 * hysteresis when slots reshuffle as drivers join or leave. Call every frame.
 */
export function calibratePlayerSlot(
  physicsBuf: Buffer,
  graphicsBuf: Buffer,
  state: PlayerSlotState,
  activeCars: number,
): void {
  const slotCount = Math.min(Math.max(activeCars || 1, 1), MAX_CAR_SLOTS);
  const coordinateBase = GRAPHICS_EVO.car_coordinates_base.offset;
  const { scores, previousCoordinates } = state;

  for (let slot = slotCount; slot < MAX_CAR_SLOTS; slot++) {
    scores[slot] = 0;
    previousCoordinates[slot * 3] = 0;
    previousCoordinates[slot * 3 + 2] = 0;
  }

  if (activeCars === 1) {
    state.slot = 0;
    return;
  }

  const identifiedSlot = slotWithPlayerCarId(graphicsBuf, slotCount);
  if (identifiedSlot !== -1) {
    state.slot = identifiedSlot;
    return;
  }

  const speedKmh = physicsBuf.readFloatLE(PHYSICS.speedKmh.offset);
  const velocityX = physicsBuf.readFloatLE(PHYSICS.velocityX.offset);
  const velocityZ = physicsBuf.readFloatLE(PHYSICS.velocityZ.offset);
  const velocityMagnitude = Math.sqrt(velocityX * velocityX + velocityZ * velocityZ);
  const moving = speedKmh >= SPEED_THRESHOLD_KMH && velocityMagnitude >= 0.1;

  let bestSlot = -1;
  let bestScore = -Infinity;
  let runnerUpScore = -Infinity;
  for (let slot = 0; slot < slotCount; slot++) {
    const x = graphicsBuf.readFloatLE(coordinateBase + slot * 12);
    const z = graphicsBuf.readFloatLE(coordinateBase + slot * 12 + 8);
    const previousX = previousCoordinates[slot * 3];
    const previousZ = previousCoordinates[slot * 3 + 2];
    const hadPrevious = previousX !== 0 || previousZ !== 0;
    previousCoordinates[slot * 3] = x;
    previousCoordinates[slot * 3 + 2] = z;

    if (moving && hadPrevious) {
      const deltaX = x - previousX;
      const deltaZ = z - previousZ;
      const deltaMagnitude = Math.sqrt(deltaX * deltaX + deltaZ * deltaZ);
      const cosine = deltaMagnitude > MIN_DELTA_M
        ? (velocityX * deltaX + velocityZ * deltaZ) / (velocityMagnitude * deltaMagnitude)
        : 0;
      scores[slot] += SCORE_ALPHA * (cosine - scores[slot]);
    }

    const score = scores[slot];
    if (score > bestScore) {
      runnerUpScore = bestScore;
      bestScore = score;
      bestSlot = slot;
    } else if (score > runnerUpScore) {
      runnerUpScore = score;
    }
  }

  if (!moving) return;
  state.scoredFrames++;
  if (state.scoredFrames < CALIBRATION_FRAMES || bestSlot < 0) return;

  if (state.slot === -1) {
    if (bestScore - runnerUpScore >= LOCK_MARGIN) state.slot = bestSlot;
    return;
  }
  if (state.slot >= slotCount) {
    state.slot = bestSlot;
  } else if (bestSlot !== state.slot && bestScore - scores[state.slot] >= SWITCH_MARGIN) {
    state.slot = bestSlot;
  }
}

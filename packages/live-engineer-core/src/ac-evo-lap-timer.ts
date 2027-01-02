const MAX_SLOTS = 64;
const MIN_LAP_S = 20;
const MAX_LAP_S = 1800;
const MAX_STEP_MS = 2000;
const MAX_STEP_M = 150;
const MAX_SPEED_MPS = 150;
/** Moving cars repeat a position for less than this; a longer repeat is a parked car, which must not earn distance. */
const MAX_REPEAT_MS = 200;
/** Positions and the clock are not read at the same moment, so one short step can hold more than its own movement. */
const CLOCK_JITTER_MS = 100;
const GATE_HALF_WIDTH_M = 40;
const WRAP_HIGH = 0.9;
const WRAP_LOW = 0.1;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

interface AcEvoLapTimerInputs {
  keys: readonly string[];
  /** True when a key stays with its car, so cars that join or leave do not touch the others. */
  stableKeys: boolean;
  playerRow: number;
  xs: readonly unknown[];
  zs: readonly unknown[];
  timeMs: number;
  playerLapFraction: number | null;
  /** True while a slot must not be timed (pits, disconnected, pace car). */
  skip: (row: number) => boolean;
}

interface SlotState {
  prevX: number;
  prevZ: number;
  /** When the car was last seen at a new position; the game repeats positions between its updates. */
  prevMs: number;
  sampleMs: number;
  tracking: boolean;
  lapStartMs: number | null;
  lastLapS: number | null;
  bestLapS: number | null;
  seen: number;
}

interface Gate {
  x: number;
  z: number;
  hx: number;
  hz: number;
}

interface AcEvoDerivedLap {
  lastLapS: number | null;
  bestLapS: number | null;
}

/**
 * AC Evo has no per-car lap times. The start/finish gate is learned from the player's own lap-fraction wrap
 * (position and heading at the crossing); every slot is then timed crossing-to-crossing by intersecting its
 * position steps with that gate. A lap is published only when both crossings were observed without a
 * discontinuity (pit, teleport, gap in samples, reverse, slot change).
 */
export class AcEvoLapTimer {
  private readonly slots = new Map<string, SlotState>();
  private gate: Gate | null = null;
  private playerPrevFraction: number | null = null;
  private playerPrevX = Number.NaN;
  private playerPrevZ = Number.NaN;
  private playerPrevMs = Number.NaN;
  private rowCount = -1;
  private generation = 0;
  private lastTimeMs = Number.NEGATIVE_INFINITY;

  reset(): void {
    this.slots.clear();
    this.gate = null;
    this.playerPrevFraction = null;
    this.playerPrevX = Number.NaN;
    this.playerPrevZ = Number.NaN;
    this.playerPrevMs = Number.NaN;
    this.rowCount = -1;
    this.lastTimeMs = Number.NEGATIVE_INFINITY;
  }

  lapOf(key: string): AcEvoDerivedLap | null {
    const slot = this.slots.get(key);
    return slot && (slot.lastLapS !== null || slot.bestLapS !== null) ? slot : null;
  }

  update(input: AcEvoLapTimerInputs): void {
    const { keys, xs, zs, timeMs } = input;
    if (!finite(timeMs)) return;
    if (timeMs < this.lastTimeMs) this.reset();
    this.lastTimeMs = timeMs;
    const count = Math.min(keys.length, xs.length, zs.length, MAX_SLOTS);
    if (!input.stableKeys) this.dropShiftedRows(count);
    this.learnGate(input, count);
    this.generation += 1;
    for (let row = 0; row < count; row += 1) {
      const key = keys[row]!;
      this.step(key, row, input);
      const slot = this.slots.get(key);
      if (slot) slot.seen = this.generation;
    }
    if (!input.stableKeys) this.dropUnseen();
  }

  /** Row numbers move to other cars when the number of rows changes. */
  private dropShiftedRows(count: number): void {
    if (this.rowCount >= 0 && this.rowCount !== count) this.slots.clear();
    this.rowCount = count;
  }

  private dropUnseen(): void {
    for (const [key, slot] of this.slots) if (slot.seen !== this.generation) this.slots.delete(key);
  }

  private learnGate(input: AcEvoLapTimerInputs, count: number): void {
    const { playerRow, timeMs } = input;
    const fraction = input.playerLapFraction;
    const x = playerRow >= 0 && playerRow < count ? input.xs[playerRow] : undefined;
    const z = playerRow >= 0 && playerRow < count ? input.zs[playerRow] : undefined;
    if (fraction === null || !finite(x) || !finite(z) || input.skip(playerRow)) {
      this.playerPrevFraction = null;
      return;
    }
    const prev = this.playerPrevFraction;
    if (this.gate === null && prev !== null && prev > WRAP_HIGH && fraction < WRAP_LOW && timeMs > this.playerPrevMs) {
      const forward = 1 - prev + fraction;
      const t = forward > 0 ? (1 - prev) / forward : 0;
      const dx = x - this.playerPrevX;
      const dz = z - this.playerPrevZ;
      const distance = Math.hypot(dx, dz);
      if (distance > 0 && distance <= MAX_STEP_M) {
        this.gate = { x: this.playerPrevX + dx * t, z: this.playerPrevZ + dz * t, hx: dx / distance, hz: dz / distance };
      }
    }
    this.playerPrevFraction = fraction;
    this.playerPrevX = x;
    this.playerPrevZ = z;
    this.playerPrevMs = timeMs;
  }

  private step(key: string, row: number, input: AcEvoLapTimerInputs): void {
    const x = input.xs[row];
    const z = input.zs[row];
    const slot = this.slots.get(key);
    if (!finite(x) || !finite(z) || input.skip(row)) {
      if (slot) {
        slot.tracking = false;
        slot.lapStartMs = null;
      }
      return;
    }
    const timeMs = input.timeMs;
    if (!slot) {
      this.slots.set(key, { prevX: x, prevZ: z, prevMs: timeMs, sampleMs: timeMs, tracking: true, lapStartMs: null, lastLapS: null, bestLapS: null, seen: this.generation });
      return;
    }
    if (!slot.tracking) {
      slot.tracking = true;
      slot.prevX = x;
      slot.prevZ = z;
      slot.prevMs = timeMs;
      slot.sampleMs = timeMs;
      return;
    }
    const sampleGapMs = timeMs - slot.sampleMs;
    slot.sampleMs = timeMs;
    const dtMs = timeMs - slot.prevMs;
    const dx = x - slot.prevX;
    const dz = z - slot.prevZ;
    const distance = Math.hypot(dx, dz);
    if (dtMs <= 0) return;
    if (distance === 0 && sampleGapMs <= MAX_STEP_MS) return;
    const movingMs = Math.min(dtMs, Math.max(sampleGapMs, MAX_REPEAT_MS)) + CLOCK_JITTER_MS;
    const continuous = sampleGapMs <= MAX_STEP_MS && distance <= MAX_STEP_M && distance <= MAX_SPEED_MPS * movingMs / 1000;
    if (!continuous) slot.lapStartMs = null;
    else if (this.gate) this.crossGate(slot, dx, dz, timeMs, Math.min(dtMs, MAX_STEP_MS));
    slot.prevX = x;
    slot.prevZ = z;
    slot.prevMs = timeMs;
  }

  private crossGate(slot: SlotState, dx: number, dz: number, timeMs: number, dtMs: number): void {
    const gate = this.gate!;
    const s0 = (slot.prevX - gate.x) * gate.hx + (slot.prevZ - gate.z) * gate.hz;
    const s1 = s0 + dx * gate.hx + dz * gate.hz;
    if (s0 < 0 === s1 < 0) return;
    const t = -s0 / (s1 - s0);
    const crossX = slot.prevX + dx * t - gate.x;
    const crossZ = slot.prevZ + dz * t - gate.z;
    if (Math.abs(-crossX * gate.hz + crossZ * gate.hx) > GATE_HALF_WIDTH_M) return;
    if (s1 < 0) {
      slot.lapStartMs = null;
      return;
    }
    const crossingMs = timeMs - dtMs + dtMs * t;
    if (slot.lapStartMs !== null) {
      const lapS = (crossingMs - slot.lapStartMs) / 1000;
      if (lapS >= MIN_LAP_S && lapS <= MAX_LAP_S) {
        slot.lastLapS = lapS;
        slot.bestLapS = slot.bestLapS === null ? lapS : Math.min(slot.bestLapS, lapS);
      }
    }
    slot.lapStartMs = crossingMs;
  }
}

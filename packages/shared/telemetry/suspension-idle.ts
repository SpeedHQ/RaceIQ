import type { TelemetryPacket } from "./types";

/** Front left, front right, rear left, rear right. */
export type SuspensionCorners = [number, number, number, number];

/** Where a car's suspension sits while it is parked. */
export interface SuspensionIdle {
  travelM: SuspensionCorners;
  /** The same height on the game's 0–1 normalized travel scale. */
  norm: SuspensionCorners;
}

const SUSPENSION_IDLE_FIELDS = [
  "SuspensionTravelMFL", "SuspensionTravelMFR", "SuspensionTravelMRL", "SuspensionTravelMRR",
  "NormSuspensionTravelFL", "NormSuspensionTravelFR", "NormSuspensionTravelRL", "NormSuspensionTravelRR",
] as const;

export type SuspensionIdlePacket = Partial<Pick<TelemetryPacket, "Speed" | (typeof SUSPENSION_IDLE_FIELDS)[number]>>
  & { acc?: Pick<NonNullable<TelemetryPacket["acc"]>, "pitStatus"> };

const CORNERS = 4;
const PARKED_SPEED_MPS = 0.5;
const WINDOW_FRAMES = 60;
/** The body keeps moving for a while after the wheels stop, so a parked window has to stay within this span. */
const SETTLED_SPAN_M = 0.002;
/** Smaller corrections do not change what a driver sees, and every correction is written to the session. */
const REPORTED_CHANGE = 0.02;

function median(sorted: ArrayLike<number>): number {
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function insertSorted(sorted: number[], value: number): void {
  let low = 0, high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < value) low = middle + 1;
    else high = middle;
  }
  sorted.splice(low, 0, value);
}

/**
 * Finds the parked height of one session. A car stopped out on track can stand on a slope or a kerb, so stops
 * in the pit box replace all others. The height is the median over the settled windows and is corrected while
 * the session goes on.
 */
export class SuspensionIdleTracker {
  private readonly window = SUSPENSION_IDLE_FIELDS.map(() => new Float64Array(WINDOW_FRAMES));
  private windowMedians = SUSPENSION_IDLE_FIELDS.map((): number[] => []);
  private readonly lowest = new Float64Array(CORNERS);
  private readonly highest = new Float64Array(CORNERS);
  private count = 0;
  private windowInPitBox = false;
  private measuredInPitBox = false;
  private reported: SuspensionIdle | null = null;

  get idle(): SuspensionIdle | null {
    return this.reported;
  }

  /** Returns the parked height on the frames that find or correct it, and null on every other frame. */
  observe(packet: SuspensionIdlePacket): SuspensionIdle | null {
    if (!this.isParked(packet)) {
      this.count = 0;
      return null;
    }
    const inPitBox = packet.acc?.pitStatus === "in_pit";
    if (this.measuredInPitBox && !inPitBox) {
      this.count = 0;
      return null;
    }
    if (inPitBox !== this.windowInPitBox) this.count = 0;
    this.windowInPitBox = inPitBox;
    if (!this.staysSettled(packet)) {
      this.count = 0;
      this.staysSettled(packet);
    }
    for (let field = 0; field < SUSPENSION_IDLE_FIELDS.length; field++) {
      this.window[field]![this.count] = packet[SUSPENSION_IDLE_FIELDS[field]!]!;
    }
    this.count++;
    if (this.count < WINDOW_FRAMES) return null;
    this.count = 0;
    return this.closeWindow();
  }

  private closeWindow(): SuspensionIdle | null {
    if (this.windowInPitBox && !this.measuredInPitBox) {
      this.measuredInPitBox = true;
      this.windowMedians = SUSPENSION_IDLE_FIELDS.map(() => []);
    }
    const medians = this.windowMedians.map((values, field) => {
      insertSorted(values, median(this.window[field]!.sort()));
      return median(values);
    });
    const norm = medians.slice(CORNERS) as SuspensionCorners;
    if (this.reported?.norm.every((value, corner) => Math.abs(value - norm[corner]!) < REPORTED_CHANGE)) return null;
    this.reported = { travelM: medians.slice(0, CORNERS) as SuspensionCorners, norm };
    return this.reported;
  }

  /** A game that is still loading reports every corner as exactly zero. */
  private isParked(packet: SuspensionIdlePacket): boolean {
    if (packet.Speed === undefined || !(Math.abs(packet.Speed) < PARKED_SPEED_MPS)) return false;
    let measured = false;
    for (let field = 0; field < SUSPENSION_IDLE_FIELDS.length; field++) {
      const value = packet[SUSPENSION_IDLE_FIELDS[field]!];
      if (value === undefined || !Number.isFinite(value)) return false;
      if (field < CORNERS && value !== 0) measured = true;
    }
    return measured;
  }

  private staysSettled(packet: SuspensionIdlePacket): boolean {
    let settled = true;
    for (let corner = 0; corner < CORNERS; corner++) {
      const travel = packet[SUSPENSION_IDLE_FIELDS[corner]!]!;
      this.lowest[corner] = this.count === 0 ? travel : Math.min(this.lowest[corner]!, travel);
      this.highest[corner] = this.count === 0 ? travel : Math.max(this.highest[corner]!, travel);
      if (this.highest[corner]! - this.lowest[corner]! > SETTLED_SPAN_M) settled = false;
    }
    return settled;
  }
}

/** The parked height within a run of frames, or null when the car never stood still in them. */
export function suspensionIdleFromPackets(packets: Iterable<SuspensionIdlePacket>): SuspensionIdle | null {
  const tracker = new SuspensionIdleTracker();
  for (const packet of packets) tracker.observe(packet);
  return tracker.idle;
}

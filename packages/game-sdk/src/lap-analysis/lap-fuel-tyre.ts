import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Fuel used over a lap, in litres. Prefers the parser-provided per-lap fuel field
 * (ACC & AC-Evo both populate `acc.fuelPerLap`, litres) — the game's own rolling
 * estimate, read from the last frame that reports a positive value (most complete
 * at lap end). Falls back to the Δ of remaining fuel across the lap's frames
 * (first − last; `Fuel` is litres-remaining for ACC/AC-Evo).
 *
 * Returns undefined when neither source is usable — including legacy laps with no
 * stored telemetry — so the caller omits the metric instead of reporting 0.
 */
export function deriveFuelPerLap(packets: TelemetryPacket[]): number | undefined {
  if (packets.length < 2) return undefined;

  // Prefer the game-computed per-lap fuel field, latest positive reading.
  for (let i = packets.length - 1; i >= 0; i--) {
    const f = packets[i].acc?.fuelPerLap;
    if (typeof f === "number" && Number.isFinite(f) && f > 0) return round2(f);
  }

  // Fallback: fuel burned = remaining at lap start − remaining at lap end.
  const first = packets[0].Fuel;
  const last = packets[packets.length - 1].Fuel;
  if (typeof first === "number" && typeof last === "number") {
    const delta = first - last;
    // Guard against noise/refuels: a real GT lap burns a few litres, never
    // negative and never a full tank.
    if (delta > 0 && delta < 100) return round2(delta);
  }

  return undefined;
}

/**
 * Worst-tyre wear at lap end, as a percentage worn (0 = new, 100 = fully worn).
 *
 * `TireWearFL/FR/RL/RR` are a 0..1 fraction worn (higher = more worn) on
 * AC Evo and F1 (which divides its raw 0..100 channel by 100). ACC and missing
 * F1 damage packets use -1 for unavailable wear, so negatives are skipped. Reads the
 * last frame whose four tyres are all finite and ≥ 0 (most worn, and complete at
 * lap end), then reports the single worst tyre × 100.
 *
 * Returns undefined when no frame carries a usable reading — legacy laps with no
 * stored telemetry, or games without a wear channel — so the caller omits the
 * metric instead of reporting 0.
 */
export function deriveTyreWear(packets: TelemetryPacket[]): number | undefined {
  for (let i = packets.length - 1; i >= 0; i--) {
    const packet = packets[i];
    const frontLeft = packet.TireWearFL;
    const frontRight = packet.TireWearFR;
    const rearLeft = packet.TireWearRL;
    const rearRight = packet.TireWearRR;
    if (
      typeof frontLeft !== "number" ||
      !Number.isFinite(frontLeft) ||
      frontLeft < 0 ||
      typeof frontRight !== "number" ||
      !Number.isFinite(frontRight) ||
      frontRight < 0 ||
      typeof rearLeft !== "number" ||
      !Number.isFinite(rearLeft) ||
      rearLeft < 0 ||
      typeof rearRight !== "number" ||
      !Number.isFinite(rearRight) ||
      rearRight < 0
    ) {
      continue;
    }
    return round2(Math.max(frontLeft, frontRight, rearLeft, rearRight) * 100);
  }
  return undefined;
}

/** Stored when a lap was derived and its source reported no compound. */
const TYRE_COMPOUND_NONE = "";

/**
 * Tyre compound as the game names it, from the first frame that carries one.
 * The first frame wins so a lap that ends in the pits keeps the compound it
 * was driven on.
 */
export function deriveTyreCompound(packets: TelemetryPacket[]): string | undefined {
  for (const packet of packets) {
    const f1 = packet.f1?.tyreCompound;
    if (f1 && f1 !== "unknown") return f1;
    const kunos = packet.acc?.tireCompound;
    if (kunos) return kunos;
    const front = packet.lmu?.frontTireCompound;
    const rear = packet.lmu?.rearTireCompound;
    if (front && rear) return front === rear ? front : `${front} / ${rear}`;
    if (front || rear) return front || rear;
    if (packet.screenTireCompound) return packet.screenTireCompound;
  }
  return undefined;
}

/** Minimal DB surface persistLapMetrics needs (DbAdapter satisfies it). */
interface LapMetricsWriter {
  setLapMetrics(lapId: number, fuelPerLap: number | null, tyreWear: number | null, tyreCompound: string): Promise<void>;
}

/** Derive fuel, tyre wear and tyre compound from in-memory frames and persist them on the lap row. */
export async function persistLapMetrics(
  writer: LapMetricsWriter,
  lapId: number,
  packets: TelemetryPacket[],
): Promise<void> {
  const fuelPerLap = deriveFuelPerLap(packets) ?? null;
  const tyreWear = deriveTyreWear(packets) ?? null;
  await writer.setLapMetrics(lapId, fuelPerLap, tyreWear, deriveTyreCompound(packets) ?? TYRE_COMPOUND_NONE);
}

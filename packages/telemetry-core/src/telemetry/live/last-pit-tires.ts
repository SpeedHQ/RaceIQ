import type { LastPitReading, LastPitTires } from "@raceiq/shared/telemetry/live/last-pit-tires";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

type Wheels = LastPitReading["wheels"];
interface Snapshot { readonly wheels: Wheels; readonly changedAtMs: number }
interface PreviousReadings { readonly carcassMiddleC?: Wheels; readonly wear?: Wheels }

const CORNERS = ["fl", "fr", "rl", "rr"] as const;

const finiteOrNull = (value: number | undefined): number | null => value !== undefined && Number.isFinite(value) ? value : null;
const fractionOrNull = (value: number | undefined): number | null => value !== undefined && value >= 0 && value <= 1 ? value : null;

function carcassMiddle(packet: TelemetryPacket): Wheels {
  return {
    fl: finiteOrNull(packet.TireCarcassTempMiddleFL), fr: finiteOrNull(packet.TireCarcassTempMiddleFR),
    rl: finiteOrNull(packet.TireCarcassTempMiddleRL), rr: finiteOrNull(packet.TireCarcassTempMiddleRR),
  };
}

function wear(packet: TelemetryPacket): Wheels {
  return {
    fl: fractionOrNull(packet.TireWearFL), fr: fractionOrNull(packet.TireWearFR),
    rl: fractionOrNull(packet.TireWearRL), rr: fractionOrNull(packet.TireWearRR),
  };
}

function nextSnapshot(previous: Snapshot | undefined, wheels: Wheels, observedAtMs: number): Snapshot | undefined {
  if (CORNERS.every((corner) => wheels[corner] === null)) return undefined;
  if (previous && CORNERS.every((corner) => previous.wheels[corner] === wheels[corner])) return previous;
  return { wheels, changedAtMs: observedAtMs };
}

function hasNewValue(wheels: Wheels, previous: Wheels | undefined): boolean {
  return CORNERS.some((corner) => wheels[corner] !== null && wheels[corner] !== previous?.[corner]);
}

function reading(snapshot: Snapshot, observedAtMs: number): LastPitReading {
  return { wheels: snapshot.wheels, unchangedForMs: Math.max(0, observedAtMs - snapshot.changedAtMs) };
}

/** Follows iRacing's pit-only tire readings, which keep their value between pit stops, for one live feed. */
export class LastPitTiresTracker {
  private carId = "";
  private sessionUID = "";
  private sessionId: number | null = null;
  private nativeSessionChanged = false;
  private carcassMiddleC: Snapshot | undefined;
  private wear: Snapshot | undefined;
  /** Readings of the car or session that just ended; the game can keep reporting them until its next snapshot. */
  private previous: PreviousReadings | undefined;

  update(packet: TelemetryPacket, sessionId: number | null, observedAtMs: number): LastPitTires {
    if (this.enterSession(packet, sessionId)) this.retire();
    const temperatures = carcassMiddle(packet);
    const wears = wear(packet);
    if (this.previous) {
      if (!hasNewValue(temperatures, this.previous.carcassMiddleC) && !hasNewValue(wears, this.previous.wear)) return {};
      this.previous = undefined;
    }
    this.carcassMiddleC = nextSnapshot(this.carcassMiddleC, temperatures, observedAtMs);
    this.wear = nextSnapshot(this.wear, wears, observedAtMs);
    return {
      ...(this.carcassMiddleC ? { carcassMiddleC: reading(this.carcassMiddleC, observedAtMs) } : {}),
      ...(this.wear ? { wear: reading(this.wear, observedAtMs) } : {}),
    };
  }

  /** True when the packet starts another car or session. */
  private enterSession(packet: TelemetryPacket, sessionId: number | null): boolean {
    const carId = packet.carId || this.carId;
    const sessionUID = packet.sessionUID || this.sessionUID;
    const nativeChange = (this.carId !== "" && carId !== this.carId) || (this.sessionUID !== "" && sessionUID !== this.sessionUID);
    this.carId = carId;
    this.sessionUID = sessionUID;
    if (nativeChange) this.nativeSessionChanged = true;
    if (sessionId === null || sessionId === this.sessionId) return nativeChange;

    const replacesSession = this.sessionId !== null;
    // RaceIQ can assign its session ID some packets after the game changed car or session; that change already counted.
    const alreadyCounted = this.nativeSessionChanged;
    this.sessionId = sessionId;
    this.nativeSessionChanged = false;
    return nativeChange || (replacesSession && !alreadyCounted);
  }

  private retire(): void {
    if (this.carcassMiddleC || this.wear) this.previous = { carcassMiddleC: this.carcassMiddleC?.wheels, wear: this.wear?.wheels };
    this.carcassMiddleC = undefined;
    this.wear = undefined;
  }
}

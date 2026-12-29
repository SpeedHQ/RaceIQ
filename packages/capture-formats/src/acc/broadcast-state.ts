import { getAccCarClass } from "@raceiq/game-acc-metadata/racing/cars/acc";
import type { AccBroadcastCar, AccBroadcastEntry, AccBroadcastExtension, AccBroadcastMessage, AccBroadcastSnapshot, AccBroadcastSourceReason } from "@raceiq/shared/telemetry/acc-broadcast";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { AccBroadcastCaptureEvent } from "./broadcast-capture";
import { parseAccBroadcastMessage } from "./broadcast-protocol";

type MessageOf<Type extends AccBroadcastMessage["type"]> = Extract<AccBroadcastMessage, { type: Type }>;

const SESSION_TYPE: Record<number, string> = { 0: "practice", 4: "qualifying", 9: "superpole", 10: "race", 11: "hotlap", 12: "hotstint", 13: "hotlap_superpole", 14: "replay" };
const LOCATION: Record<number, string> = { 1: "track", 2: "pit_lane", 3: "pit_entry", 4: "pit_exit" };
const location = (value: number): string => LOCATION[value] ?? "unknown";
const validCarIndex = (value: number): boolean => Number.isInteger(value) && value >= 0 && value <= 0xffff;
const validDriverIndex = (value: number, count: number): boolean => Number.isInteger(value) && value >= 0 && value < count;

/** A driver swap keeps the car; another model, number or team is another car under the same index. */
function isAnotherCar(known: AccBroadcastEntry, next: AccBroadcastEntry): boolean {
  return known.carModelType !== next.carModelType || known.raceNumber !== next.raceNumber || known.teamName !== next.teamName;
}

export class AccBroadcastState {
  private eventIndex = -1;
  private sessionIndex = -1;
  private sessionTypeValue = "unknown";
  private phaseValue = 0;
  private sessionTimeMs = -1;
  private playerCarIndex = -1;
  private connected = false;
  private registered = false;
  private malformedReason: AccBroadcastSourceReason | null = null;
  private lastRealtimeAt = -Infinity;
  private membership: Set<number> | null = null;
  private readonly entries = new Map<number, AccBroadcastEntry>();
  private readonly cars = new Map<number, AccBroadcastCar>();
  private readonly carUpdatedAt = new Map<number, number>();
  private readonly rawEvidence = new Map<string, AccBroadcastCaptureEvent>();
  /** The entry list each kept row was accepted under, which a later list may have replaced. */
  private readonly acceptedUnder = new Map<string, AccBroadcastCaptureEvent>();
  /** Whether a phase or clock that goes back starts a new session. Replay turns it off for recorders that did not do this. */
  detectsRestarts = true;
  private malformedPrerequisites: readonly AccBroadcastCaptureEvent[] = [];
  private readonly now: () => number;
  private readonly competitorStaleMs: number;

  constructor(options: { now?: () => number; competitorStaleMs?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.competitorStaleMs = options.competitorStaleMs ?? 1_000;
  }

  setSocketConnected(value: boolean, evidence?: AccBroadcastCaptureEvent): void {
    if (!value || !this.connected) {
      this.clearEvidence();
      this.registered = false;
      this.rawEvidence.delete("registration");
    }
    this.connected = value;
    if (evidence) this.rawEvidence.set("socket", evidence);
  }

  setRegistered(value: boolean, evidence?: AccBroadcastCaptureEvent): void {
    this.registered = value;
    if (!value) {
      this.clearEvidence();
    }
    if (evidence) this.rawEvidence.set("registration", evidence);
  }

  markMalformed(reason: AccBroadcastSourceReason = "malformed-datagram", evidence?: AccBroadcastCaptureEvent): void {
    // Joined validation failures need their earlier raw facts to fail the same
    // way in a new recording (for example, driver index versus entry identity).
    this.malformedPrerequisites = evidence
      ? [...this.rawEvidence].filter(([key]) => key !== "socket" && key !== "registration" && key !== "malformed").map(([, event]) => event)
        .concat(...this.acceptedUnder.values())
      : [];
    this.clearEvidence();
    this.malformedReason = reason;
    if (evidence) this.rawEvidence.set("malformed", evidence);
  }

  apply(message: AccBroadcastMessage, receivedAt = this.now(), evidence?: AccBroadcastCaptureEvent): void {
    switch (message.type) {
      case "registration-result": return this.setRegistered(message.success, evidence);
      case "realtime-update": return this.applySession(message, receivedAt, evidence);
      case "entry-list": return this.applyEntryList(message, evidence);
      case "entry-list-car": return this.applyEntry(message, evidence);
      case "realtime-car-update": return this.applyCar(message, receivedAt, evidence);
    }
  }

  private applySession(message: MessageOf<"realtime-update">, receivedAt: number, evidence?: AccBroadcastCaptureEvent): void {
    if (this.startsNewSession(message)) this.clearEvidence();
    this.eventIndex = message.eventIndex;
    this.sessionIndex = message.sessionIndex;
    this.sessionTypeValue = SESSION_TYPE[message.sessionType] ?? "unknown";
    this.phaseValue = message.phase;
    if (message.sessionTimeMs >= 0) {
      this.sessionTimeMs = message.sessionTimeMs;
      if (evidence) this.rawEvidence.set("session-clock", evidence);
    }
    this.lastRealtimeAt = receivedAt;
    this.setPlayerCarIndex(message.focusedCarIndex);
    if (evidence) this.rawEvidence.set("session", evidence);
  }

  /** A restarted session can keep both indexes, but its phase or clock goes back. */
  private startsNewSession(message: MessageOf<"realtime-update">): boolean {
    if (this.sessionIndex < 0) return false;
    if (this.sessionIndex !== message.sessionIndex || this.eventIndex !== message.eventIndex) return true;
    if (!this.detectsRestarts) return false;
    return message.phase < this.phaseValue || (message.sessionTimeMs >= 0 && message.sessionTimeMs < this.sessionTimeMs);
  }

  private applyEntryList({ carIndexes }: MessageOf<"entry-list">, evidence?: AccBroadcastCaptureEvent): void {
    if (carIndexes.length > 64) return this.markMalformed("too-many-competitors", evidence);
    const allowed = new Set(carIndexes);
    if (allowed.size !== carIndexes.length || carIndexes.some((index) => !validCarIndex(index))) return this.markMalformed("duplicate-car-index", evidence);
    this.membership = allowed;
    if (evidence) this.rawEvidence.set("membership", evidence);
    for (const carIndex of this.entries.keys()) if (!allowed.has(carIndex)) {
      this.entries.delete(carIndex);
      this.forgetEvidence(`entry:${carIndex}`);
    }
    for (const carIndex of this.cars.keys()) if (!allowed.has(carIndex)) this.forgetCar(carIndex);
  }

  private applyEntry(message: MessageOf<"entry-list-car">, evidence?: AccBroadcastCaptureEvent): void {
    const { carIndex, currentDriverIndex, drivers } = message;
    if (!validCarIndex(carIndex)) return this.markMalformed("malformed-datagram", evidence);
    if (this.membership && !this.membership.has(carIndex)) return;
    const known = this.entries.get(carIndex);
    if (known && isAnotherCar(known, message)) this.forgetCar(carIndex);
    const car = this.cars.get(carIndex);
    if (!validDriverIndex(currentDriverIndex, drivers.length) || (car && !validDriverIndex(car.driverIndex, drivers.length))) {
      return this.markMalformed("invalid-driver-index", evidence);
    }
    if (!known && this.entries.size >= 64) return this.markMalformed("too-many-competitors", evidence);
    this.entries.set(carIndex, message);
    if (evidence) this.keepRowEvidence(`entry:${carIndex}`, evidence);
  }

  /** Car updates name no session. Only an entry list requested after a session change proves that they belong to the new one. */
  private applyCar(message: MessageOf<"realtime-car-update">, receivedAt: number, evidence?: AccBroadcastCaptureEvent): void {
    const { carIndex, driverIndex, driverCount } = message;
    if (!validCarIndex(carIndex)) return this.markMalformed("malformed-datagram", evidence);
    if (!this.membership?.has(carIndex)) return;
    const entry = this.entries.get(carIndex);
    if (!validDriverIndex(driverIndex, driverCount) || (entry && !validDriverIndex(driverIndex, entry.drivers.length))) {
      return this.markMalformed("invalid-driver-index", evidence);
    }
    this.cars.set(carIndex, message);
    this.carUpdatedAt.set(carIndex, receivedAt);
    if (evidence) this.keepRowEvidence(`car:${carIndex}`, evidence);
  }

  private forgetCar(carIndex: number): void {
    this.cars.delete(carIndex);
    this.carUpdatedAt.delete(carIndex);
    this.forgetEvidence(`car:${carIndex}`);
  }

  private keepRowEvidence(key: string, evidence: AccBroadcastCaptureEvent): void {
    this.rawEvidence.set(key, evidence);
    const list = this.rawEvidence.get("membership");
    if (list) this.acceptedUnder.set(key, list);
    else this.acceptedUnder.delete(key);
  }

  private forgetEvidence(key: string): void {
    this.rawEvidence.delete(key);
    this.acceptedUnder.delete(key);
  }

  hasEntry(carIndex: number): boolean { return this.entries.has(carIndex); }
  needsEntryList(): boolean {
    if (!this.membership) return true;
    for (const index of this.membership) if (!this.entries.has(index)) return true;
    return false;
  }
  setPlayerCarIndex(carIndex: number): void { this.playerCarIndex = validCarIndex(carIndex) ? carIndex : -1; }
  reset(evidence?: AccBroadcastCaptureEvent): void {
    this.clearEvidence();
    this.connected = false;
    this.registered = false;
    this.malformedReason = null;
    this.rawEvidence.clear();
    this.malformedPrerequisites = [];
    if (evidence) this.rawEvidence.set("socket", evidence);
  }

  sourceStatus(now = this.now()): AccBroadcastSnapshot["source"] {
    let complete = this.membership !== null && this.membership.size > 0 && this.membership.has(this.playerCarIndex);
    if (complete) for (const index of this.membership!) {
      if (!this.entries.has(index) || !this.cars.has(index)) { complete = false; break; }
    }
    if (this.malformedReason) {
      // Recovery must use only complete evidence received after the malformed generation.
      let recovered = this.connected && this.registered && this.sessionIndex >= 0 && complete
        && now - this.lastRealtimeAt <= this.competitorStaleMs;
      if (recovered) for (const at of this.carUpdatedAt.values()) {
        if (now - at > this.competitorStaleMs) { recovered = false; break; }
      }
      if (!recovered) return { state: "malformed", reasonCode: this.malformedReason };
      this.malformedReason = null;
      this.rawEvidence.delete("malformed");
      this.malformedPrerequisites = [];
    }
    if (!this.connected) return { state: "unavailable", reasonCode: "not-connected" };
    if (!this.registered) return { state: "unavailable", reasonCode: "not-registered" };
    if (this.sessionIndex < 0) return { state: "unavailable", reasonCode: "no-session" };
    if (now - this.lastRealtimeAt > this.competitorStaleMs) return { state: "stale", reasonCode: "source-timeout" };
    if (!complete) return { state: "unavailable", reasonCode: "incomplete-grid" };
    return { state: "available", reasonCode: "ready" };
  }

  captureContext(): readonly AccBroadcastCaptureEvent[] {
    const events = new Set([...this.malformedPrerequisites, ...this.rawEvidence.values(), ...this.acceptedUnder.values()]);
    return [...events].sort((a, b) => a.sequence - b.sequence);
  }

  snapshot(): AccBroadcastSnapshot {
    const now = this.now();
    const source = this.sourceStatus(now);
    if (source.state !== "available") return { source };
    const rows = [...this.membership!].sort((a, b) => a - b).map((index) => ({ car: this.cars.get(index)!, entry: this.entries.get(index)! }));
    const extension: AccBroadcastExtension = {
      sessionIndex: this.sessionIndex,
      sessionType: this.sessionTypeValue,
      phase: this.phaseValue,
      playerCarIndex: this.playerCarIndex,
      playerCarClassId: getAccCarClass(this.entries.get(this.playerCarIndex)!.carModelType) ?? "",
      carIndex: rows.map(({ car }) => car.carIndex),
      driverId: rows.map(({ car }) => `${car.carIndex}:${car.driverIndex}`),
      driverName: rows.map(({ entry, car }) => `${entry.drivers[car.driverIndex]!.firstName} ${entry.drivers[car.driverIndex]!.lastName}`.trim()),
      carClassId: rows.map(({ entry }) => getAccCarClass(entry.carModelType) ?? ""),
      carClassName: rows.map(({ entry }) => getAccCarClass(entry.carModelType) ?? ""),
      lapsComplete: rows.map(({ car }) => car.laps),
      position: rows.map(({ car }) => car.position),
      pitStatus: rows.map(({ car }) => location(car.location) === "track" ? "out" : location(car.location)),
      trackLocation: rows.map(({ car }) => location(car.location)),
      positionX: rows.map(({ car }) => car.worldPosX),
      positionY: rows.map(() => 0),
      positionZ: rows.map(({ car }) => car.worldPosY),
      speed: rows.map(({ car }) => car.kmh / 3.6),
      yaw: rows.map(({ car }) => car.yaw),
      lastLapTime: rows.map(({ car }) => car.lastLapTimeMs === null ? 0 : car.lastLapTimeMs / 1000),
      bestLapTime: rows.map(({ car }) => car.bestLapTimeMs === null ? 0 : car.bestLapTimeMs / 1000),
      lastLapValid: rows.map(({ car }) => car.lastLapValid),
      connected: rows.map(({ car }) => now - this.carUpdatedAt.get(car.carIndex)! <= this.competitorStaleMs),
    };
    return { source, extension };
  }

  private clearEvidence(): void {
    this.eventIndex = -1;
    this.sessionIndex = -1;
    this.sessionTypeValue = "unknown";
    this.phaseValue = 0;
    this.sessionTimeMs = -1;
    this.lastRealtimeAt = -Infinity;
    this.membership = null;
    this.entries.clear();
    this.cars.clear();
    this.carUpdatedAt.clear();
    this.playerCarIndex = -1;
    this.acceptedUnder.clear();
    for (const key of this.rawEvidence.keys()) {
      if (key !== "socket" && key !== "registration" && key !== "malformed") this.rawEvidence.delete(key);
    }
  }
}

export function attachAccBroadcastSnapshot(packet: TelemetryPacket, playerCarIndex: number, snapshot: AccBroadcastSnapshot): void {
  if (!packet.acc) return;
  const broadcast = snapshot.source.state === "available" && snapshot.extension?.playerCarIndex === playerCarIndex ? snapshot.extension : undefined;
  packet.acc.broadcastSource = { source: "acc-broadcast", ...snapshot.source };
  Object.assign(packet.acc, {
    broadcastSessionIndex: broadcast?.sessionIndex,
    broadcastSessionType: broadcast?.sessionType,
    broadcastPhase: broadcast?.phase,
    broadcastPlayerCarIndex: broadcast?.playerCarIndex,
    broadcastPlayerCarClassId: broadcast?.playerCarClassId,
    broadcastCarIndex: broadcast?.carIndex,
    broadcastDriverId: broadcast?.driverId,
    broadcastDriverName: broadcast?.driverName,
    broadcastCarClassId: broadcast?.carClassId,
    broadcastCarClassName: broadcast?.carClassName,
    broadcastLapsComplete: broadcast?.lapsComplete,
    broadcastPosition: broadcast?.position,
    broadcastPitStatus: broadcast?.pitStatus,
    broadcastTrackLocation: broadcast?.trackLocation,
    broadcastPositionX: broadcast?.positionX,
    broadcastPositionY: broadcast?.positionY,
    broadcastPositionZ: broadcast?.positionZ,
    broadcastSpeed: broadcast?.speed,
    broadcastYaw: broadcast?.yaw,
    broadcastLastLapTime: broadcast?.lastLapTime,
    broadcastBestLapTime: broadcast?.bestLapTime,
    broadcastLastLapValid: broadcast?.lastLapValid,
    broadcastConnected: broadcast?.connected,
  });
}

/** Applies one received or recorded event. Returns the message of a readable datagram. */
export function applyAccBroadcastEvent(state: AccBroadcastState, event: AccBroadcastCaptureEvent): AccBroadcastMessage | null {
  switch (event.kind) {
    case "socket-open": state.setSocketConnected(true, event); return null;
    case "socket-close":
    case "socket-error": state.setSocketConnected(false, event); return null;
    case "explicit-reset": state.reset(event); return null;
    case "queue-overflow": state.markMalformed("capture-overflow", event); return null;
    case "datagram": {
      const message = parseAccBroadcastMessage(event.payload);
      if (message) state.apply(message, event.receivedAtMs, event);
      else state.markMalformed("malformed-datagram", event);
      return message;
    }
  }
}
import type { RaceEventBatchV1, RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { GapCrossing } from "./gap-lap-history";
import { appendWithCap } from "./tracker-math";

const MAX_LAPS = 500;
const MAX_EVENTS = 500;
const REPEAT_WINDOW_MS = 5000;
const JOINED_AFTER_S = 5;

interface RaceLapCar {
  carId: string;
  isPlayer: boolean;
  position: number | null;
  classPosition: number | null;
  /** Pit state at the player's start/finish crossing; null when the game does not report it. */
  inPit: boolean | null;
  /** Seen in the pits at any time during the lap. */
  pitted: boolean;
}

interface RaceLapRow {
  lap: number;
  caution: boolean;
  cars: readonly RaceLapCar[];
}

interface RecordedRaceEvent {
  lap: number;
  sessionTimeMs: number;
  family: RaceEventV1["family"];
  eventKey: string;
  subjectId: string | null;
  payload: RaceEventV1["payload"];
}

export interface RecordingStart {
  lap: number;
  lapTimeS: number;
  /** Laps before `lap`, or the start of it, are missing. */
  joinedMidSession: boolean;
}

/** Player car id for games that report no other cars. */
const PLAYER_ONLY_ID = "player";

function rowOf({ lap, caution, field, pittedCars, playerPitted }: GapCrossing, packet: TelemetryPacket): RaceLapRow {
  const listed = field.onTrack ? field.cars.filter(({ isPlayer }) => isPlayer) : field.cars;
  const cars = listed.map(({ id, isPlayer, position, classPosition, inPit }) => ({
    carId: id, isPlayer, position, classPosition, inPit: isPlayer ? field.playerInPit : inPit, pitted: isPlayer ? playerPitted : pittedCars.has(id),
  }));
  if (!field.player) {
    const position = packet.RacePosition > 0 ? packet.RacePosition : null;
    cars.push({ carId: PLAYER_ONLY_ID, isPlayer: true, position, classPosition: null, inPit: field.playerInPit, pitted: playerPitted });
  }
  return { lap, caution, cars };
}

/** Positions and pit visits of every car per lap, and what happened during it. */
export class RaceLapHistory {
  private rows: RaceLapRow[] = [];
  private recordedEvents: RecordedRaceEvent[] = [];
  private readonly names = new Map<string, string>();
  private readonly lastSeenMs = new Map<string, number>();
  private start: RecordingStart | null = null;
  private lap = 0;

  reset(): void {
    this.rows = [];
    this.recordedEvents = [];
    this.names.clear();
    this.lastSeenMs.clear();
    this.start = null;
    this.lap = 0;
  }

  get laps(): readonly RaceLapRow[] {
    return this.rows;
  }

  get events(): readonly RecordedRaceEvent[] {
    return this.recordedEvents;
  }

  /** Null until the first frame on track. */
  // fallow-ignore-next-line unused-class-member -- read through the race dependency in telemetry/live-pipeline.ts
  get recordingStart(): RecordingStart | null {
    return this.start;
  }

  // fallow-ignore-next-line unused-class-member -- called through the race dependency in live-strategy/engineer-queries.ts
  nameOf(carId: string): string | null {
    return this.names.get(carId) ?? null;
  }

  observe(packet: TelemetryPacket, crossing: GapCrossing | null): void {
    if (packet.IsRaceOn === 0) return;
    this.lap = packet.LapNumber;
    this.start ??= { lap: packet.LapNumber, lapTimeS: packet.CurrentLap, joinedMidSession: packet.LapNumber > 1 || packet.CurrentLap > JOINED_AFTER_S };
    if (!crossing) return;
    // A flashback drives a lap again; only the last attempt counts.
    while (this.rows.length > 0 && this.rows.at(-1)!.lap >= crossing.lap) this.rows.pop();
    for (const { id, name } of crossing.field.cars) if (name !== null) this.names.set(id, name);
    appendWithCap(this.rows, rowOf(crossing, packet), MAX_LAPS);
    this.lastSeenMs.clear();
  }

  /** Some detectors repeat an event while it lasts; repeats extend the first one. */
  onEvents({ events }: Pick<RaceEventBatchV1, "events">): void {
    for (const { family, eventKey, subjectId, payload, sessionTimeMs } of events) {
      const key = `${family}/${eventKey}/${subjectId ?? ""}`;
      const lastSeen = this.lastSeenMs.get(key);
      this.lastSeenMs.set(key, sessionTimeMs);
      if (lastSeen !== undefined && Math.abs(sessionTimeMs - lastSeen) < REPEAT_WINDOW_MS) continue;
      appendWithCap(this.recordedEvents, { lap: this.lap, sessionTimeMs, family, eventKey, subjectId: subjectId ?? null, payload }, MAX_EVENTS);
    }
  }
}

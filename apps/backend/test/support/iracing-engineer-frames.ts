import { parseIRacingSessionInfo } from "@raceiq/capture-formats/iracing/session-info";
import { IRacingSourceFrameEncoder, type IRacingValue } from "@raceiq/capture-formats/iracing/source-frame";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { renderRaceEngineerEvent } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { ProximityRadar, semanticFrameTimeMs } from "@raceiq/live-engineer-core/proximity-radar";
import type { RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import { policyFor } from "@raceiq/live-engineer-core/race-engineer/policy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { initServerGameAdapters } from "../../src/games/init";

initGameAdapters();
initServerGameAdapters();

export const PLAYER = 7;
export const TRACK_LENGTH_M = 6515;
export const CLASS_LAP_S = 100;
const SESSION_NUM = 2;
const CAR_SLOTS = 64;
const SERVICIBLE_AND_START_HIDDEN = 0x10040000;

export type SdkValues = Record<string, IRacingValue>;
interface EngineerSample { at: number; values: SdkValues }

export interface Entrant {
  carIdx: number;
  classId: number;
  className: string;
  bestLap: number;
  progress: number;
  position?: number;
  classPosition?: number;
  lastLap?: number;
  onPitRoad?: boolean;
  trackSurface?: number;
  paceCar?: boolean;
}

interface SessionInfoOptions {
  fuelMaxLitres?: number;
  fuelMaxFraction?: string;
  incidentLimit?: string;
  entrants?: readonly Pick<Entrant, "carIdx" | "classId" | "className" | "paceCar">[];
}

export const GT3 = { classId: 8, className: "GT3" } as const;
export const GTP = { classId: 9, className: "GTP" } as const;

export function sessionInfo(options: SessionInfoOptions = {}): string {
  const entrants = options.entrants ?? [{ carIdx: PLAYER, ...GT3 }];
  return [
    "---",
    "WeekendInfo:",
    " TrackName: roadamerica full",
    " TrackID: 18",
    " TrackLength: 6.515 km",
    " TrackDisplayName: Road America",
    " SessionID: 123",
    " SubSessionID: 456",
    " TrackPrecipitation: 0 %",
    " WeekendOptions:",
    "  NumStarters: 30",
    ...(options.incidentLimit === undefined ? [] : [`  IncidentLimit: ${options.incidentLimit}`]),
    "SessionInfo:",
    " Sessions:",
    " - SessionNum: 0",
    "   SessionType: Practice",
    ` - SessionNum: ${SESSION_NUM}`,
    "   SessionType: Race",
    "DriverInfo:",
    ` DriverCarIdx: ${PLAYER}`,
    " DriverCarIdleRPM: 900.000",
    " DriverCarRedLine: 8500.000",
    " DriverCarEngCylinderCount: 8",
    ` DriverCarFuelMaxLtr: ${(options.fuelMaxLitres ?? 100).toFixed(3)}`,
    ...(options.fuelMaxFraction === undefined ? [] : [` DriverCarMaxFuelPct: ${options.fuelMaxFraction}`]),
    " Drivers:",
    ...entrants.flatMap(({ carIdx, classId, className, paceCar }) => [
      ` - CarIdx: ${carIdx}`,
      `   UserName: Driver ${carIdx}`,
      `   UserID: ${1000 + carIdx}`,
      `   CarID: ${classId}`,
      `   CarScreenName: ${className} Car`,
      `   CarClassID: ${classId}`,
      `   CarClassShortName: ${className}`,
      `   CarClassEstLapTime: ${CLASS_LAP_S.toFixed(4)}`,
      `   CarIsPaceCar: ${paceCar ? 1 : 0}`,
      "   IsSpectator: 0",
    ]),
    "...",
  ].join("\n");
}

const RACE_VALUES: SdkValues = {
  SessionNum: SESSION_NUM,
  SessionState: 4,
  SessionFlags: SERVICIBLE_AND_START_HIDDEN,
  SessionTimeRemain: 604_800,
  SessionLapsTotal: 32_767,
  IsOnTrack: true,
  OnPitRoad: false,
  PlayerTrackSurface: 3,
  PlayerIncidents: 0,
  PlayerCarPosition: 5,
  PlayerCarClassPosition: 5,
  Speed: 60,
  RPM: 7000,
  Throttle: 1,
  Brake: 0,
  Clutch: 1,
  Gear: 5,
  FuelLevel: 60,
  EngineWarnings: 0,
  Voltage: 13.8,
  Precipitation: 0,
  CarLeftRight: 1,
  Lap: 3,
  LapDistPct: 0.5,
  LapDist: TRACK_LENGTH_M / 2,
  LapCurrentLapTime: 50,
  LapLastLapTime: 100,
  LapBestLapTime: 100,
};

/** Laps started and lap position at `progress` laps, counting the first racing lap as 1. */
export const lapValues = (progress: number): SdkValues => {
  const lap = Math.floor(progress);
  return { Lap: lap, LapDistPct: progress - lap, LapDist: (progress - lap) * TRACK_LENGTH_M };
};

export const flags = (bits: number): SdkValues => ({ SessionFlags: SERVICIBLE_AND_START_HIDDEN | bits });

export const perCar = <T extends number | boolean>(fallback: T, byCar: Readonly<Record<number, T>>): T[] =>
  Array.from({ length: CAR_SLOTS }, (_, carIdx) => byCar[carIdx] ?? fallback);

const column = <T extends number | boolean>(entrants: readonly Entrant[], fallback: T, read: (entrant: Entrant) => T): T[] =>
  perCar(fallback, Object.fromEntries(entrants.map((entrant) => [entrant.carIdx, read(entrant)])));

export const fieldValues = (entrants: readonly Entrant[]): SdkValues => ({
  CarIdxPosition: column(entrants, 0, (car) => car.position ?? 0),
  CarIdxClassPosition: column(entrants, 0, (car) => car.classPosition ?? 0),
  CarIdxLap: column(entrants, -1, (car) => Math.floor(car.progress)),
  CarIdxLapCompleted: column(entrants, -1, (car) => Math.floor(car.progress) - 1),
  CarIdxLapDistPct: column(entrants, -1, (car) => car.progress - Math.floor(car.progress)),
  CarIdxEstTime: column(entrants, 0, (car) => (car.progress - Math.floor(car.progress)) * CLASS_LAP_S),
  CarIdxOnPitRoad: column(entrants, false, (car) => car.onPitRoad ?? false),
  CarIdxTrackSurface: column(entrants, -1, (car) => car.trackSurface ?? 3),
  CarIdxLastLapTime: column(entrants, -1, (car) => car.lastLap ?? car.bestLap),
  CarIdxBestLapTime: column(entrants, -1, (car) => car.bestLap),
});

export function samples(fromS: number, toS: number, stepS: number, values: (at: number) => SdkValues): EngineerSample[] {
  const count = Math.round((toS - fromS) / stepS);
  return Array.from({ length: count + 1 }, (_, index) => {
    const at = fromS + index * stepS;
    return { at, values: values(at) };
  });
}

interface EngineerRecord { at: number; key: string; payload: Record<string, unknown> }
interface EngineerLine extends EngineerRecord { text: string }

interface EngineerRun {
  packets: TelemetryPacket[];
  events: EngineerRecord[];
  lines: EngineerLine[];
  eventsOf(key: string): EngineerRecord[];
  textsOf(key: string): string[];
  timesOf(key: string): number[];
}

/** Encoded SDK source frames through the iRacing parser, live projector, detector, policy and English renderer. */
export function driveEngineer(frames: readonly EngineerSample[], info: string = sessionInfo()): EngineerRun {
  const adapter = getServerGame("iracing");
  const parserState = adapter.createParserState!();
  const encoder = new IRacingSourceFrameEncoder();
  const session = parseIRacingSessionInfo(info, SESSION_NUM);
  const projector = new LiveTelemetryProjector();
  const gaps = new GapTrendTracker();
  const radar = new ProximityRadar();
  const detector = new RaceEventDetector();
  const policy = policyFor("iracing");
  const packets: TelemetryPacket[] = [];
  const events: EngineerRecord[] = [];
  const lines: EngineerLine[] = [];
  const record = (at: number, event: RaceEventV1): EngineerRecord => ({ at, key: event.eventKey, payload: { ...event.payload } });

  for (const { at, values } of frames) {
    const raw = encoder.encode({
      schemaVersion: 3,
      session,
      values: { ...RACE_VALUES, ...values, SessionTime: at, SessionTick: Math.round(at * 60) },
      sessionInfo: info,
      sessionInfoUpdate: 1,
    });
    const packet = adapter.tryParse(raw, parserState);
    if (!packet) throw new Error(`iRacing parser rejected the frame at ${at} s`);
    packets.push(packet);
    const { radarFrame, semanticFrame } = projector.project({
      packet, nativeValues: adapter.liveNativeValues!(parserState), receivedAtMs: packet.TimestampMS,
    });
    const frame = radarFrame ?? semanticFrame;
    const timeMs = semanticFrameTimeMs(frame);
    const trend = gaps.feed(frame, timeMs);
    const proximity = radar.feed(frame, timeMs);
    const batch = detector.detect(semanticFrame, { gapTrend: trend, radar: proximity.radar, spotter: proximity.spotter });
    for (const event of batch.events) events.push(record(at, event));
    for (const { event } of policy.evaluate(batch, () => 0).submissions) {
      const speech = renderRaceEngineerEvent(event, { language: "en" });
      if (speech) lines.push({ ...record(at, event), text: speech.text });
    }
  }

  return {
    packets, events, lines,
    eventsOf: (key) => events.filter((event) => event.key === key),
    textsOf: (key) => lines.filter((line) => line.key === key).map((line) => line.text),
    timesOf: (key) => lines.filter((line) => line.key === key).map((line) => line.at),
  };
}

export const aiContext = (packets: TelemetryPacket[]): string => getServerGame("iracing").buildAiContext!(packets);

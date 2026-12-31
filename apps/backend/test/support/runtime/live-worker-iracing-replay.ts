import { readIRacingFrames } from "@raceiq/capture-formats/iracing/dump";
import { createIRacingSourceDecoderState, decodeIRacingSourceFrame, type IRacingSessionSnapshot } from "@raceiq/capture-formats/iracing/source-frame";
import type { IRacingSdkSnapshot } from "@raceiq/game-iracing/sdk-reader";
import type { IRacingFrameReader } from "@raceiq/game-iracing/source";

type SessionIdentity = Pick<IRacingSessionSnapshot, "sessionId" | "carId" | "carName" | "trackId" | "trackName">;

export interface IRacingReplayPlan {
  /** Keeps every nth frame of the 10 Hz recording. */
  stride: number;
  from: number;
  to: number;
  /** Replayed frame at which disk logging is switched on, and the one at which it starts writing. */
  logging?: { enabledAt: number; activeAt: number };
  /** Splits the replay evenly between these sessions instead of the recorded one. */
  sessions?: readonly SessionIdentity[];
}

const CAPTURE = "packages/test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz";

function sessionInfoYaml(session: IRacingSessionSnapshot): string {
  return `WeekendInfo:
  TrackID: ${session.trackId}
  TrackLength: ${session.trackLengthM / 1000} km
  TrackDisplayName: ${JSON.stringify(session.trackName)}
  SessionID: ${session.sessionId}
  SubSessionID: ${session.subSessionId}
SplitTimeInfo:
  Sectors:
${(session.sectorStarts ?? [0]).map((start, index) => `  - SectorNum: ${index}\n    SectorStartPct: ${start}`).join("\n")}
DriverInfo:
  DriverCarIdx: ${session.driverCarIdx}
  DriverCarIdleRPM: ${session.engineIdleRpm}
  DriverCarRedLine: ${session.engineRedlineRpm}
  DriverCarEngCylinderCount: ${session.engineCylinderCount}
  Drivers:
  - CarIdx: ${session.driverCarIdx}
    CarID: ${session.carId}
    CarScreenName: ${JSON.stringify(session.carName)}
    CarClassID: ${session.carClassId}
    CarClassShortName: ${JSON.stringify(session.carClassName)}
`;
}

function replaySnapshots({ stride, from, to, logging, sessions }: IRacingReplayPlan): IRacingSdkSnapshot[] {
  const decoder = createIRacingSourceDecoderState();
  const frames = readIRacingFrames(CAPTURE, to).map((raw) => {
    const frame = decodeIRacingSourceFrame(raw, decoder);
    if (!frame) throw new Error("iRacing recording has an unreadable frame");
    return { session: frame.session, values: { ...frame.values } };
  }).filter((_, index) => index >= from && (index - from) % stride === 0);
  return frames.map(({ session, values }, index) => {
    const sessionIndex = sessions ? Math.floor(index * sessions.length / frames.length) : 0;
    return {
      tick: Number(values.SessionTick),
      sessionInfoUpdate: sessionIndex,
      sessionInfo: sessionInfoYaml({ ...session, ...sessions?.[sessionIndex] }),
      values: logging
        ? { ...values, IsDiskLoggingEnabled: index >= logging.enabledAt, IsDiskLoggingActive: index >= logging.activeAt }
        : values,
    };
  });
}

const PEEKED_VALUES = new Set<string | symbol>(["IsOnTrack", "SessionNum"]);

/** Hands every recorded snapshot to the iRacing source exactly once. */
export class IRacingReplayReader implements IRacingFrameReader {
  readonly exhausted: Promise<void>;
  private readonly snapshots: readonly IRacingSdkSnapshot[];
  private readonly resolveExhausted: () => void;
  private nextIndex = 0;
  private offered = false;
  private started = false;

  constructor(plan: IRacingReplayPlan) {
    this.snapshots = replaySnapshots(plan);
    const { promise, resolve } = Promise.withResolvers<void>();
    this.exhausted = promise;
    this.resolveExhausted = resolve;
  }

  start(): void {
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
  }

  /**
   * The source polls faster than it captures and keeps only the newest row, so a
   * row stays on offer until the source reads more than the driver context it checks on every poll.
   */
  readLatest(): IRacingSdkSnapshot | null {
    const snapshot = this.snapshots[this.nextIndex];
    if (!this.started || this.offered || !snapshot) return null;
    this.offered = true;
    const take = () => this.take();
    let taken = false;
    const markTaken = () => {
      if (taken) return;
      taken = true;
      take();
    };
    return {
      ...snapshot,
      values: new Proxy(snapshot.values, {
        get(values, key, receiver) {
          if (!PEEKED_VALUES.has(key)) markTaken();
          return Reflect.get(values, key, receiver);
        },
        ownKeys(values) {
          markTaken();
          return Reflect.ownKeys(values);
        },
      }),
    };
  }

  private take(): void {
    this.offered = false;
    this.nextIndex++;
    if (this.nextIndex === this.snapshots.length) this.resolveExhausted();
  }
}

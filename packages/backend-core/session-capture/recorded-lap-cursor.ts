import type { SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";

/** A saved lap and where it lies in the recording it was cut from. */
export interface RecordedLap {
  lapId: number;
  lapNumber: number;
  startOffset: number;
  frameCount: number;
}

/** What one record is to the laps around it. */
export interface RecordPlacement {
  /** The lap this record belongs to; null between laps. */
  lap: RecordedLap | null;
  /** This frame is the first of `lap`. */
  startsLap: boolean;
  /** The lap that ended with the frame before this one, which this frame gives its finish time. */
  finishes: RecordedLap | null;
}

/** The laps of a session do not fit its recording: the file is cut short, damaged, or belongs to another session. */
class RecordedLapMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordedLapMismatchError";
  }
}

/** Follows a recording front to back and says which lap each record belongs to. */
export class RecordedLapCursor {
  private readonly laps: readonly RecordedLap[];
  private nextLap = 0;
  private lap: RecordedLap | null = null;
  private framesLeft = 0;
  private ended: RecordedLap | null = null;
  private inContext = false;

  constructor(laps: readonly RecordedLap[]) {
    this.laps = laps.toSorted((a, b) => a.startOffset - b.startOffset);
  }

  place(record: SessionCaptureRecord): RecordPlacement {
    return record.kind === "frame" ? this.placeFrame(record) : this.placeMarker(record.kind);
  }

  /** The lap whose last frame ended the recording. Throws when a lap is missing from it. */
  finish(): RecordedLap | null {
    const missing = this.framesLeft > 0 ? this.lap : this.laps[this.nextLap];
    if (missing) throw new RecordedLapMismatchError(`Recording ends before the end of lap ${missing.lapNumber}`);
    return this.ended;
  }

  private placeMarker(kind: SessionCaptureRecord["kind"]): RecordPlacement {
    if (kind === "segment-context") this.inContext = true;
    else if (kind === "segment-context-end") this.inContext = false;
    else if (kind === "segment-boundary" || kind === "parser-bootstrap") {
      this.inContext = false;
      this.ended = null;
    }
    return { lap: this.lap, startsLap: false, finishes: null };
  }

  private placeFrame(record: Extract<SessionCaptureRecord, { kind: "frame" }>): RecordPlacement {
    const startsLap = this.startsNextLap(record);
    if (startsLap && this.lap) this.endAtSharedFrame(this.lap);
    if (this.lap && this.inContext) throw new RecordedLapMismatchError(`Lap ${this.lap.lapNumber} contains frames of another segment`);
    const finishes = this.ended;
    this.ended = null;
    if (startsLap) {
      this.lap = this.laps[this.nextLap++]!;
      this.framesLeft = this.lap.frameCount;
    }
    const { lap } = this;
    if (lap && --this.framesLeft === 0) {
      this.ended = lap;
      this.lap = null;
    }
    return { lap, startsLap, finishes };
  }

  private startsNextLap({ offset, prefixOffset }: Extract<SessionCaptureRecord, { kind: "frame" }>): boolean {
    const next = this.laps[this.nextLap];
    if (!next) return false;
    if (next.startOffset === offset || next.startOffset === prefixOffset) return true;
    if (next.startOffset < offset) throw new RecordedLapMismatchError(`Lap ${next.lapNumber} does not start on a recorded frame`);
    return false;
  }

  /** Older releases counted the first frame of the next lap as the last frame of this lap. */
  private endAtSharedFrame(lap: RecordedLap): void {
    if (this.framesLeft !== 1 || lap.frameCount === 1) throw new RecordedLapMismatchError(`Lap ${lap.lapNumber} overlaps the lap after it`);
    this.framesLeft = 0;
    this.lap = null;
    this.ended = lap;
  }
}

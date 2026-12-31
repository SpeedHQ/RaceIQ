/** Sole use of the stored recordings. The signal aborts as soon as a new recording starts. */
export interface RecordingLease {
  readonly signal: AbortSignal;
  release(): void;
}

/** A session with a new recording, and the files it used before. */
export interface ReplacedRecording {
  sessionId: number;
  files: readonly string[];
}

/** The main thread, as other threads reach it. Only it knows which session records and which files are being read. */
interface RecordingOwner {
  acquireLease(): Promise<RecordingLease | null>;
  removeReplaced(replaced: ReplacedRecording): void;
}

let owner: RecordingOwner | null = null;

/** Call this on a thread that may write recordings but does not own them. */
export function setRecordingOwner(next: RecordingOwner | null): void {
  owner = next;
}

/** Null on the main thread. */
export function recordingOwner(): RecordingOwner | null {
  return owner;
}

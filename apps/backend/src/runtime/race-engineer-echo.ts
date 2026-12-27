import { isEcho, spokenWords } from "@raceiq/shared/platform/voice-chat/echo";
import { VOICE_CHAT_MAX_UTTERANCE_MS } from "@raceiq/shared/platform/voice-chat/protocol";

/** Speech is detected and its audio leaves the speakers a little after each really started. */
const OVERLAP_TOLERANCE_MS = 1_500;

export interface SpokenLine {
  words: string[];
  callout: boolean;
  endedAt: number | null;
}

/** Remembers what came out of the radio, so hands-free listening does not answer itself. */
export class SpokenLog {
  private lines: SpokenLine[] = [];
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  start(text: string, callout: boolean): SpokenLine {
    const oldest = this.now() - VOICE_CHAT_MAX_UTTERANCE_MS - OVERLAP_TOLERANCE_MS;
    this.lines = this.lines.filter((line) => line.endedAt === null || line.endedAt >= oldest);
    const line: SpokenLine = { words: spokenWords(text), callout, endedAt: null };
    this.lines.push(line);
    return line;
  }

  end(line: SpokenLine): void {
    line.endedAt ??= this.now();
  }

  endCallouts(): void {
    for (const line of this.lines) if (line.callout) this.end(line);
  }

  /** Only lines heard during the speech count: a driver may repeat the engineer's words later. */
  isEcho(heard: string[], startedAgoMs: number): boolean {
    const from = this.now() - startedAgoMs - OVERLAP_TOLERANCE_MS;
    const said = this.lines.filter((line) => line.endedAt === null || line.endedAt >= from).flatMap((line) => line.words);
    return isEcho(heard, said);
  }
}

import type { OcrText, ScreenPenalty } from "@raceiq/shared/telemetry/live/screen-standings";
import { ROUNDING, VOTE_CONFIDENCE, type PenaltyCell } from "./validate";

const VOTES_KEPT = 10;
const MIN_VOTES = 2;
const MIN_SHARE = 0.6;
const MIN_AVERAGE_CONFIDENCE = 0.8;

interface Entry<T> { key: string; value: T; confidence: number }

/** Settles repeated uncertain reads of one cell. Two reads in a row that agree on something else start it again. */
class Vote<T> {
  private entries: Entry<T>[] = [];
  private lastKey: string | null = null;
  private emptyReads = 0;

  private leading(entries: readonly Entry<T>[]): { key: string; votes: Entry<T>[]; weight: number } | null {
    const byKey = new Map<string, Entry<T>[]>();
    for (const entry of entries) {
      const votes = byKey.get(entry.key);
      if (votes) votes.push(entry);
      else byKey.set(entry.key, [entry]);
    }
    let best: { key: string; votes: Entry<T>[]; weight: number } | null = null;
    for (const [key, votes] of byKey) {
      const weight = votes.reduce((sum, { confidence }) => sum + confidence, 0);
      if (!best || weight > best.weight) best = { key, votes, weight };
    }
    return best;
  }

  add(entry: Entry<T>): void {
    const previous = this.leading(this.entries);
    this.entries = [...this.entries, entry].slice(-VOTES_KEPT);
    if (entry.key === this.lastKey && previous && previous.key !== entry.key) this.entries = this.entries.slice(-2);
    this.lastKey = entry.key;
    this.emptyReads = 0;
  }

  addEmpty(): void {
    this.lastKey = null;
    this.emptyReads += 1;
    if (this.emptyReads >= 2) this.entries = [];
  }

  addUnreadable(): void {
    this.lastKey = null;
    this.emptyReads = 0;
  }

  /** Two reads in a row showed an empty cell, and nothing since. */
  get isEmpty(): boolean {
    return this.emptyReads >= 2;
  }

  get winner(): readonly Entry<T>[] | null {
    const best = this.leading(this.entries);
    if (!best || best.votes.length < MIN_VOTES) return null;
    const total = this.entries.reduce((sum, { confidence }) => sum + confidence, 0);
    const isClear = best.weight >= total * MIN_SHARE - ROUNDING && best.weight >= best.votes.length * MIN_AVERAGE_CONFIDENCE - ROUNDING;
    return isClear ? best.votes : null;
  }
}

/** Names compare without spaces and punctuation. */
const nameKey = (name: string): string => name.replace(/[\s\p{P}\p{S}]/gu, "");

export class NameVote {
  private readonly vote = new Vote<string>();

  add(name: OcrText | null): void {
    if (!name) return;
    const key = nameKey(name.text);
    if (key === "" || name.confidence < VOTE_CONFIDENCE) this.vote.addUnreadable();
    else this.vote.add({ key, value: name.text, confidence: name.confidence });
  }

  get name(): string | null {
    return this.vote.winner?.reduce((best, entry) => entry.confidence > best.confidence ? entry : best).value ?? null;
  }

  get key(): string | null {
    return this.vote.winner?.[0]?.key ?? null;
  }
}

const PIT_STOPS = /^\d{1,2}$/;

/** Two reads must agree, whatever their confidence: the model gives a correct 0 a low one, because it also looks like the letter O. */
export class PitStopVote {
  private readonly vote = new Vote<number>();

  add(cell: OcrText | null): void {
    if (!cell) return;
    if (PIT_STOPS.test(cell.text)) this.vote.add({ key: cell.text, value: Number(cell.text), confidence: 1 });
    else this.vote.addUnreadable();
  }

  get pitStops(): number | null {
    return this.vote.winner?.[0]?.value ?? null;
  }
}

export class PenaltyVote {
  private readonly vote = new Vote<ScreenPenalty>();

  add(cell: PenaltyCell): void {
    if (cell.state === "empty") this.vote.addEmpty();
    else if (cell.state === "unreadable") this.vote.addUnreadable();
    // A distance can change between reads, so only its presence is voted on.
    else this.vote.add({ key: cell.penalty.kind === "time" ? `time ${cell.penalty.seconds}` : cell.penalty.kind, value: cell.penalty, confidence: cell.confidence });
  }

  get penalty(): ScreenPenalty | null {
    return this.vote.winner?.at(-1)?.value ?? null;
  }

  get isEmpty(): boolean {
    return this.vote.isEmpty;
  }
}

import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { ENGINEER_ANSWER_MAX_CHARS, ENGINEER_ANSWER_MAX_SENTENCES } from "@raceiq/shared/racing/live/engineer-questions";

// A single capital before the full stop is an initial, as in "M. Verstappen".
const SENTENCE_END = /(?<!(?:^|\s)\p{Lu})[.!?…]+["'”’)\]]*(?=\s)|\n/u;
// German writes ordinals as digits and a full stop, as in "auf dem 3. Platz".
const GERMAN_SENTENCE_END = /(?<!(?:^|\s)\p{Lu}|\S\s+\d{1,2}(?=\.))[.!?…]+["'”’)\]]*(?=\s)|\n/u;
const LIST_NUMBER = /^\s*\d+[.)]$/;

function clean(text: string): string {
  return text.replace(/^\s*(?:[-*•]|#+)\s+/, "").replace(/[*`#]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "").replace(/\s+/g, " ").trim();
}

/** Splits a streamed answer into sentences and enforces the answer limits, whatever the provider sends. */
export class AnswerSentences {
  /** No more text is needed; the model can stop. */
  limited = false;
  private pending = "";
  private count = 0;
  private length = 0;
  private readonly sentenceEnd: RegExp;

  constructor(language: LiveEngineerCalloutLanguage) {
    this.sentenceEnd = language === "de" ? GERMAN_SENTENCE_END : SENTENCE_END;
  }

  push(text: string): string[] {
    if (this.limited) return [];
    this.pending += text;
    const sentences: string[] = [];
    while (!this.limited) {
      const end = this.sentenceEnd.exec(this.pending);
      if (!end) break;
      const length = end.index + end[0].length;
      const sentence = this.pending.slice(0, length);
      this.pending = this.pending.slice(length);
      if (!LIST_NUMBER.test(sentence)) this.accept(sentence, sentences);
    }
    if (!this.limited && !this.fits(clean(this.pending))) this.limited = true;
    return sentences;
  }

  /** The rest of an answer that ended by itself. */
  finish(): string[] {
    const sentences: string[] = [];
    if (!this.limited) this.accept(this.pending, sentences);
    this.limited = true;
    return sentences;
  }

  private accept(raw: string, sentences: string[]): void {
    const sentence = clean(raw);
    if (!/[\p{L}\p{N}]/u.test(sentence)) return;
    if (!this.fits(sentence)) {
      this.limited = true;
      return;
    }
    this.length += sentence.length + (this.count > 0 ? 1 : 0);
    this.count++;
    sentences.push(sentence);
    if (this.count === ENGINEER_ANSWER_MAX_SENTENCES) this.limited = true;
  }

  private fits(sentence: string): boolean {
    return this.length + sentence.length + (this.count > 0 ? 1 : 0) <= ENGINEER_ANSWER_MAX_CHARS;
  }
}

import type { AssistantUiSpeechPlayback, AssistantUiSpeechPlayer, AssistantUiVoiceHost } from "../../../contracts";

export type SpeechNotice = "tts-missing" | "tts-start-failed" | "tts-crashed" | "tts-failed";

const PREEMPTED_RETRY_MS = 500;
const MAX_PREEMPTED_RETRIES = 30;

interface SpeechQueueOptions {
  synthesize: AssistantUiVoiceHost["synthesize"];
  player: AssistantUiSpeechPlayer;
  /** True while speech is being generated and none of the reply has been heard yet. */
  onPreparing: (preparing: boolean) => void;
  onSpeaking: () => void;
  onDrained: () => void;
  onNotice: (notice: SpeechNotice) => void;
}

interface Sentence { text: string; failures: number; preempted: number; broken?: boolean }

/** Speaks sentences in order, fetching at most one ahead of the one playing. */
export class SpeechQueue {
  private queue: Sentence[] = [];
  private inflight: { sentence: Sentence; playback: AssistantUiSpeechPlayback }[] = [];
  private controller = new AbortController();
  private pumping = false;
  private finished = false;
  private paused = false;
  private muted = false;
  private audible = false;
  private preparing = false;

  private readonly options: SpeechQueueOptions;

  constructor(options: SpeechQueueOptions) {
    this.options = options;
  }

  begin(): void {
    this.cancel();
    this.muted = false;
  }

  push(sentences: string[]): void {
    if (this.muted) return;
    this.finished = false;
    this.queue.push(...sentences.map((text) => ({ text, failures: 0, preempted: 0 })));
    this.updatePreparing();
    void this.pump();
  }

  finish(): void {
    this.finished = true;
    this.checkDrained();
  }

  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      this.queue.unshift(...this.inflight.map((entry) => entry.sentence));
      for (const sentence of this.queue) {
        sentence.broken = false;
        sentence.failures = 0;
      }
      this.halt();
    } else {
      this.updatePreparing();
      void this.pump();
    }
  }

  cancel(): void {
    this.muted = true;
    this.finished = false;
    this.queue = [];
    this.halt();
  }

  private halt(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.pumping = false;
    this.inflight = [];
    this.audible = false;
    this.updatePreparing();
    this.options.player.stop();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    const { signal } = this.controller;
    while (!signal.aborted && !this.paused && this.queue.length) {
      if (this.inflight.length > 1) {
        await this.inflight[0].playback.ended;
        continue;
      }
      await this.speak(this.queue[0], signal);
    }
    if (signal.aborted) return;
    this.pumping = false;
    this.checkDrained();
  }

  private async speak(sentence: Sentence, signal: AbortSignal): Promise<void> {
    let playback: AssistantUiSpeechPlayback | undefined;
    try {
      const response = await this.options.synthesize(sentence.text, signal);
      if (signal.aborted) return;
      this.reportBrokenEngine(sentence, response.status);
      if (response.status === 409) return await this.retryPreempted(sentence);
      if (response.status === 503) return await this.abandonSpeech(response, signal);
      if (!response.ok || !response.body) return this.drop("tts-failed");
      this.queue.shift();
      playback = this.play(sentence, response.body, signal);
      await playback.received;
    } catch {
      if (!signal.aborted) await this.retryFailed(sentence, playback);
    }
  }

  private reportBrokenEngine(sentence: Sentence, status: number): void {
    // A stream that broke without the radio taking the engine means the engine itself failed.
    if (sentence.broken && status !== 409) this.options.onNotice("tts-crashed");
    sentence.broken = false;
  }

  private async retryPreempted(sentence: Sentence): Promise<void> {
    sentence.preempted += 1;
    if (sentence.preempted > MAX_PREEMPTED_RETRIES) this.drop("tts-failed");
    else await delay(PREEMPTED_RETRY_MS);
  }

  private async abandonSpeech(response: Awaited<ReturnType<AssistantUiVoiceHost["synthesize"]>>, signal: AbortSignal): Promise<void> {
    const body = await response.json().catch(() => null) as { reason?: string } | null;
    if (signal.aborted) return;
    this.queue = [];
    this.muted = true;
    this.updatePreparing();
    this.options.onNotice(body?.reason === "executable-missing" ? "tts-missing" : body?.reason === "crashed" ? "tts-crashed" : "tts-start-failed");
  }

  private play(sentence: Sentence, body: ReadableStream<Uint8Array>, signal: AbortSignal): AssistantUiSpeechPlayback {
    const playback = this.options.player.play(body);
    const entry = { sentence, playback };
    this.inflight.push(entry);
    void playback.started.then(() => {
      if (signal.aborted) return;
      this.audible = true;
      this.updatePreparing();
      this.options.onSpeaking();
    });
    void playback.ended.then(() => {
      const index = this.inflight.indexOf(entry);
      if (index < 0) return;
      this.inflight.splice(index, 1);
      this.updatePreparing();
      this.checkDrained();
    });
    return playback;
  }

  private async retryFailed(sentence: Sentence, playback: AssistantUiSpeechPlayback | undefined): Promise<void> {
    if (playback) this.requeueBroken(sentence, playback);
    sentence.failures += 1;
    if (sentence.failures > 1) this.drop("tts-failed");
    else await delay(PREEMPTED_RETRY_MS);
  }

  private requeueBroken(sentence: Sentence, playback: AssistantUiSpeechPlayback): void {
    const index = this.inflight.findIndex((entry) => entry.playback === playback);
    if (index >= 0) this.inflight.splice(index, 1);
    playback.cancel();
    sentence.broken = true;
    this.queue.unshift(sentence);
  }

  private drop(notice: SpeechNotice): void {
    this.queue.shift();
    this.updatePreparing();
    this.options.onNotice(notice);
  }

  private updatePreparing(): void {
    const preparing = !this.audible && !this.paused && this.queue.length + this.inflight.length > 0;
    if (preparing === this.preparing) return;
    this.preparing = preparing;
    this.options.onPreparing(preparing);
  }

  private checkDrained(): void {
    if (!this.finished || this.paused || this.queue.length || this.inflight.length) return;
    this.finished = false;
    this.options.onDrained();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

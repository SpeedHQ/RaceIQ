import type { EngineerSpeechStatusV1, EngineerSpeechV1 } from "@raceiq/shared/racing/live/engineer-questions";
import type { RadioSpeechPlayer } from "./radio-speech-player";

type SpeechPlayer = Pick<RadioSpeechPlayer, "canPlay" | "play" | "setVolume" | "dispose">;
type SpeechPlayback = ReturnType<SpeechPlayer["play"]>;
interface ActiveSpeech { speechId: string; abort: AbortController; playback: SpeechPlayback | null }

interface EngineerSpeechSinkOptions {
  openStream: (url: string, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
  createPlayer: () => SpeechPlayer;
  report: (status: EngineerSpeechStatusV1) => void;
}

/** Plays the one stream the server asks for and reports how it went. The server decides order, pauses and repeats. */
export class EngineerSpeechSink {
  private active: ActiveSpeech | null = null;
  private player: SpeechPlayer | null = null;
  private enabled = false;
  private volume = 1;
  private readonly options: EngineerSpeechSinkOptions;

  constructor(options: EngineerSpeechSinkOptions) {
    this.options = options;
  }

  receive(message: EngineerSpeechV1 | null): void {
    if (!message) this.stop();
    else if (message.action === "play") this.play(message.speechId, message.url);
    else if (message.speechId === this.active?.speechId) this.stop();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled && this.active) this.finish(this.active, "muted");
  }

  setVolume(volume: number): void {
    this.volume = volume;
    this.player?.setVolume(volume);
  }

  dispose(): void {
    this.stop();
    this.player?.dispose();
    this.player = null;
  }

  private play(speechId: string, url: string): void {
    this.stop();
    if (!this.enabled) return this.report(speechId, "muted");
    const speech: ActiveSpeech = { speechId, abort: new AbortController(), playback: null };
    this.active = speech;
    void this.stream(speech, url).then(
      (heard) => this.finish(speech, heard ? "finished" : "failed"),
      () => this.finish(speech, "failed"),
    );
  }

  /** Resolves with whether any audio was played. */
  private async stream(speech: ActiveSpeech, url: string): Promise<boolean> {
    const player = (this.player ??= this.options.createPlayer());
    player.setVolume(this.volume);
    const [body, canPlay] = await Promise.all([this.options.openStream(url, speech.abort.signal), player.canPlay()]);
    if (this.active !== speech || !canPlay) {
      void body.cancel().catch(() => {});
      return false;
    }
    let heard = false;
    const playback = player.play(body);
    speech.playback = playback;
    void playback.started.then(() => {
      heard = true;
      if (this.active === speech) this.report(speech.speechId, "started");
    });
    await playback.received;
    await playback.ended;
    return heard;
  }

  private stop(): void {
    const speech = this.active;
    if (!speech) return;
    this.active = null;
    speech.abort.abort();
    speech.playback?.cancel();
  }

  private finish(speech: ActiveSpeech, status: "finished" | "failed" | "muted"): void {
    if (this.active !== speech) return;
    this.stop();
    this.report(speech.speechId, status);
  }

  private report(speechId: string, status: EngineerSpeechStatusV1["status"]): void {
    this.options.report({ type: "race-engineer-speech-status", speechId, status });
  }
}

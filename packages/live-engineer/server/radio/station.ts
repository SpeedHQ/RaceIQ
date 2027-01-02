import { RADIO_AUDIO_SERVER_LEAD_MS } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { isRadioEnabledForAnyGame, radioCalloutsForGame, type RadioCalloutSettings } from "@raceiq/shared/racing/radio-callouts";
import { RadioLineQueue, cutsAnswer, deliveryStatus, type RadioExperimentRun, type ScheduledRadioLine } from "./line-queue";
import { RadioMixer } from "./mixer";
import { PacketPacer } from "./packet-pacer";
import type { RadioAnswerEnd, RadioStation, RadioStationOptions, RadioStationSettings } from "./types";
import { RadioVoice } from "./voice";
import { WavDecodeError, decodeWav, skipStart } from "./wav";

const COMPLETION_DELAY_MS = RADIO_AUDIO_SERVER_LEAD_MS;

/** Everything the station takes from the runtime, replaceable so tests control time. */
export interface RadioStationRuntime {
  wallNow(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(timer: unknown): void;
}

const systemRuntime: RadioStationRuntime = {
  wallNow: () => Date.now(),
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

type FailureReason = "expired" | "tts-unavailable" | "audio-blocked" | "decode-failed";
interface Refusal {
  status: LiveEngineerDeliveryStatusV3["status"];
  reason: LiveEngineerDeliveryStatusV3["reason"];
}

/** The one line, announcement or answer being synthesized or played. */
interface Speech {
  text: string;
  /** Null for an announcement or an answer. */
  line: ScheduledRadioLine | null;
  answerId: string | null;
  keyup: boolean;
  release: boolean;
  volume: number;
  abort: AbortController;
  voice: RadioVoice | null;
  started: boolean;
  completeAt: number | null;
}

type SpeechRequest = Pick<Speech, "text" | "line" | "answerId" | "keyup" | "release" | "volume">;

function isFamilyEnabled(line: LiveEngineerVoiceLineMessageV3, settings: RadioCalloutSettings): boolean {
  const callout = line.family === "spotter" ? "spotter" : "raceEngineer";
  return line.gameId ? radioCalloutsForGame(settings, line.gameId)[callout] : isRadioEnabledForAnyGame(settings, callout);
}

class Station implements RadioStation {
  private settings: RadioStationSettings;
  private speech: Speech | null = null;
  private speaking = false;
  private callout: Speech | null = null;
  private streaming = false;
  private timer: unknown = null;
  private readonly queue: RadioLineQueue;
  private readonly mixer = new RadioMixer();
  private readonly pacer = new PacketPacer();
  private readonly options: RadioStationOptions;
  private readonly runtime: RadioStationRuntime;
  private readonly now: () => number;

  constructor(options: RadioStationOptions, runtime: RadioStationRuntime) {
    this.options = options;
    this.runtime = runtime;
    this.settings = options.settings;
    this.now = options.now ?? (() => performance.now());
    this.queue = new RadioLineQueue({ now: this.now, wallNow: () => runtime.wallNow(), report: (status) => options.onStatus(status) });
  }

  receiveLine(line: LiveEngineerVoiceLineMessageV3): void {
    const previous = this.queue.current;
    this.queue.receive(line);
    if (this.queue.current !== previous) this.startCurrentLine();
    else if (this.queue.hasWaiting) this.speech?.voice?.holdChannelOpen();
    this.settle();
  }

  experimentRunChanged(run: RadioExperimentRun): void {
    this.queue.dropOutdatedExperimentLines(run);
  }

  playAnnouncement(text: string, volume: number): void {
    if (this.queue.current) return;
    this.stopSpeech();
    this.speak({ text, line: null, answerId: null, keyup: true, release: true, volume });
    this.settle();
  }

  playAnswer(id: string, wav: ArrayBuffer, fromMs = 0): void {
    if (this.speech && this.speech.answerId === null) return;
    if (!isRadioEnabledForAnyGame(this.settings, "raceEngineer")) return this.options.onAnswerEnd(id, "muted");
    if (!this.options.hasReadyClient()) return this.options.onAnswerEnd(id, "failed");
    this.stopSpeech();
    const speech = this.startSpeech({ text: "", line: null, answerId: id, keyup: false, release: false, volume: this.settings.radioVolume });
    void this.play(speech, async () => wav, fromMs);
    this.settle();
  }

  stopAnswer(id: string): void {
    if (this.speech?.answerId !== id) return;
    this.stopSpeech();
    this.startCurrentLine();
    this.settle();
  }

  playBeep(pan: number, volume: number): void {
    if (!this.options.hasReadyClient()) return;
    this.mixer.addBeep(pan, volume);
    this.settle();
  }

  applySettings(settings: RadioStationSettings): void {
    const volumeChanged = settings.radioVolume !== this.settings.radioVolume;
    this.settings = settings;
    if (volumeChanged && this.speech) {
      this.speech.volume = settings.radioVolume;
      this.speech.voice?.setVolume(settings.radioVolume);
    }
    const line = this.queue.current;
    if (line && !isFamilyEnabled(line, settings)) this.endLine(line, "muted", "radio-disabled");
    if (!isRadioEnabledForAnyGame(settings, "raceEngineer")) this.endAnswer("muted");
    this.settle();
  }

  clientsChanged(): void {
    if (this.options.hasReadyClient()) return;
    this.mixer.clear();
    this.endAnswer("failed");
    if (this.queue.current) this.endLine(this.queue.current, "failed", "audio-blocked");
    else if (this.speech?.voice) this.stopSpeech();
    this.settle();
  }

  reset(): void {
    this.endAnswer("failed");
    this.stopSpeech();
    this.mixer.stopAll();
    this.queue.clear();
    this.settle();
  }

  dispose(): void {
    this.stopSpeech();
    this.mixer.clear();
    this.queue.clear();
    this.settle();
  }

  /** Gives the channel to the current line, passing over lines that may not start. */
  private startCurrentLine(): void {
    if (this.speech?.line) this.stopSpeech();
    if (this.waitsForAnswer(this.queue.current)) return;
    for (let line = this.queue.current; line; line = this.queue.current) {
      const refusal = this.refusalOf(line);
      if (!refusal) {
        this.stopSpeech();
        const radioStatic = this.settings.radioStaticEnabled && line.family !== "spotter";
        this.speak({ text: line.text, line, answerId: null, keyup: radioStatic && !line.chained, release: radioStatic, volume: this.settings.radioVolume });
        return;
      }
      this.options.onStatus(deliveryStatus(line.deliveryId, refusal.status, refusal.reason));
      this.queue.finish(line.deliveryId);
    }
  }

  private waitsForAnswer(line: ScheduledRadioLine | null): boolean {
    return Boolean(this.speech?.answerId && line && !cutsAnswer(line));
  }

  private refusalOf(line: ScheduledRadioLine): Refusal | null {
    if (!isFamilyEnabled(line, this.settings)) return { status: "muted", reason: "radio-disabled" };
    if (line.playbackDeadlineMs <= this.now()) return { status: "failed", reason: "expired" };
    if (!line.text) return { status: "failed", reason: "tts-unavailable" };
    if (!this.options.hasReadyClient()) return { status: "failed", reason: "audio-blocked" };
    return null;
  }

  private speak(request: SpeechRequest): void {
    const speech = this.startSpeech(request);
    void this.play(speech, () => this.options.synthesize(speech.text, speech.abort.signal));
  }

  private startSpeech(request: SpeechRequest): Speech {
    this.speech = { ...request, abort: new AbortController(), voice: null, started: false, completeAt: null };
    return this.speech;
  }

  private async play(speech: Speech, load: () => Promise<ArrayBuffer>, fromMs = 0): Promise<void> {
    let voice: RadioVoice;
    try {
      const wav = await load();
      if (this.speech !== speech) return;
      voice = new RadioVoice(skipStart(decodeWav(wav), fromMs), speech, speech.volume);
    } catch (error) {
      if (this.speech === speech) this.failSpeech(speech, error instanceof WavDecodeError ? "decode-failed" : "tts-unavailable");
      return;
    }
    if (speech.line && speech.line.playbackDeadlineMs <= this.now()) return this.failSpeech(speech, "expired");
    if (!this.options.hasReadyClient()) return this.failSpeech(speech, "audio-blocked");
    if (this.queue.hasWaiting) voice.holdChannelOpen();
    speech.voice = voice;
    this.mixer.addVoice(voice);
    this.settle();
  }

  private failSpeech(speech: Speech, reason: FailureReason): void {
    if (speech.line) this.endLine(speech.line, "failed", reason);
    else if (speech.answerId) this.endAnswer("failed");
    else this.stopSpeech();
    this.settle();
  }

  private endLine(line: ScheduledRadioLine, status: LiveEngineerDeliveryStatusV3["status"], reason?: LiveEngineerDeliveryStatusV3["reason"]): void {
    if (!this.speech?.answerId) this.stopSpeech();
    this.options.onStatus(deliveryStatus(line.deliveryId, status, reason));
    this.queue.finish(line.deliveryId);
    this.startCurrentLine();
  }

  private endAnswer(status: RadioAnswerEnd): void {
    const answerId = this.speech?.answerId;
    if (!answerId) return;
    this.stopSpeech();
    this.options.onAnswerEnd(answerId, status);
    if (!this.speech) this.startCurrentLine();
  }

  private stopSpeech(): void {
    this.speech?.abort.abort();
    this.speech?.voice?.stop();
    this.speech = null;
  }

  /** Brings packets, the wake-up timer and the speaking state up to date after any change. */
  private settle(): void {
    this.sendDuePackets();
    this.finishPlayedSpeech();
    this.scheduleWakeUp();
    this.reportCallout();
    const speaking = this.queue.current !== null || this.speech !== null;
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    this.options.onSpeakingChange(speaking);
  }

  private reportCallout(): void {
    const callout = this.speech?.answerId === null ? this.speech : null;
    if (callout === this.callout) return;
    this.callout = callout;
    this.options.onCalloutChange(callout?.text ?? null);
  }

  private sendDuePackets(): void {
    const now = this.now();
    if (this.streaming) this.pacer.skipGap(now);
    else this.pacer.resume(now);
    while (this.mixer.active && this.pacer.nextDueAt <= now) {
      this.options.emitPacket(this.mixer.renderPacket());
      this.pacer.advance();
      this.trackSpeech(now);
    }
    this.streaming = this.mixer.active;
  }

  private trackSpeech(now: number): void {
    const { speech } = this;
    if (!speech?.voice) return;
    if (speech.voice.done) speech.completeAt ??= now + COMPLETION_DELAY_MS;
    if (speech.started) return;
    speech.started = true;
    if (speech.line) this.options.onStatus(deliveryStatus(speech.line.deliveryId, "started"));
  }

  private finishPlayedSpeech(): void {
    const { speech } = this;
    if (!speech || speech.completeAt === null || speech.completeAt > this.now()) return;
    if (speech.line) this.endLine(speech.line, "completed");
    else if (speech.answerId) this.endAnswer("finished");
    else this.stopSpeech();
  }

  private scheduleWakeUp(): void {
    if (this.timer !== null) this.runtime.clearTimer(this.timer);
    this.timer = null;
    const wakeAt = Math.min(this.mixer.active ? this.pacer.nextDueAt : Infinity, this.speech?.completeAt ?? Infinity);
    if (wakeAt === Infinity) return;
    this.timer = this.runtime.setTimer(() => {
      this.timer = null;
      this.settle();
    }, Math.max(0, Math.ceil(wakeAt - this.now())));
  }
}

export function createRadioStation(options: RadioStationOptions, runtime: RadioStationRuntime = systemRuntime): RadioStation {
  return new Station(options, runtime);
}

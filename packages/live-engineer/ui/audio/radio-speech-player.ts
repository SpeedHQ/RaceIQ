import { createRadioChain } from "./live-tts-player";
import { StreamingSpeechPlayer } from "./streaming-speech-player";

/** Streamed speech with the same radio sound as the callouts. */
export class RadioSpeechPlayer extends StreamingSpeechPlayer {
  private readonly gain: GainNode;

  constructor(context: AudioContext = new AudioContext(), gain: GainNode = createRadioChain(context)) {
    super(context, gain);
    this.gain = gain;
  }

  setVolume(value: number): void {
    this.gain.gain.value = Math.min(1, Math.max(0, value));
  }
}

import {
  RADIO_AUDIO_CHANNELS,
  RADIO_AUDIO_PACKET_FRAMES,
  RADIO_AUDIO_SAMPLE_RATE,
} from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { RAMP_FRAMES, type RadioVoice } from "./voice";

const BEEP_FREQUENCY_HZ = 1000;
const BEEP_FRAMES = (60 * RADIO_AUDIO_SAMPLE_RATE) / 1000;
const BEEP_RAMP_FRAMES = (2 * RADIO_AUDIO_SAMPLE_RATE) / 1000;
const BEEP_TONE = createBeepTone();

interface Beep {
  position: number;
  left: number;
  right: number;
  stopping: boolean;
}

function createBeepTone(): Float32Array {
  const tone = new Float32Array(BEEP_FRAMES);
  for (let frame = 0; frame < BEEP_FRAMES; frame += 1) {
    const ramp = Math.min(1, frame / BEEP_RAMP_FRAMES, (BEEP_FRAMES - frame) / BEEP_RAMP_FRAMES);
    tone[frame] = Math.sin((2 * Math.PI * BEEP_FREQUENCY_HZ * frame) / RADIO_AUDIO_SAMPLE_RATE) * ramp;
  }
  return tone;
}

/** Sums voices and beeps into packets of the audio stream contract. */
export class RadioMixer {
  private voices: RadioVoice[] = [];
  private beeps: Beep[] = [];
  private readonly mono = new Float32Array(RADIO_AUDIO_PACKET_FRAMES);
  private readonly left = new Float32Array(RADIO_AUDIO_PACKET_FRAMES);
  private readonly right = new Float32Array(RADIO_AUDIO_PACKET_FRAMES);

  get active(): boolean {
    return this.beeps.length > 0 || this.voices.some((voice) => !voice.done);
  }

  addVoice(voice: RadioVoice): void {
    this.voices.push(voice);
  }

  addBeep(pan: number, volume: number): void {
    const angle = ((Math.min(1, Math.max(-1, pan)) + 1) * Math.PI) / 4;
    this.beeps.push({ position: 0, left: volume * Math.cos(angle), right: volume * Math.sin(angle), stopping: false });
  }

  /** Fades every sound out in the next packet. */
  stopAll(): void {
    for (const voice of this.voices) voice.stop();
    this.beeps = this.beeps.filter((beep) => beep.position > 0);
    for (const beep of this.beeps) beep.stopping = true;
  }

  clear(): void {
    this.voices = [];
    this.beeps = [];
  }

  renderPacket(): Uint8Array<ArrayBuffer> {
    const { left, right } = this;
    left.fill(0);
    right.fill(0);
    this.mixVoices();
    this.mixBeeps();
    const pcm = new Int16Array(RADIO_AUDIO_PACKET_FRAMES * RADIO_AUDIO_CHANNELS);
    for (let frame = 0; frame < RADIO_AUDIO_PACKET_FRAMES; frame += 1) {
      pcm[frame * 2] = Math.round(Math.min(1, Math.max(-1, left[frame])) * 32767);
      pcm[frame * 2 + 1] = Math.round(Math.min(1, Math.max(-1, right[frame])) * 32767);
    }
    return new Uint8Array(pcm.buffer);
  }

  private mixVoices(): void {
    const { mono, left, right } = this;
    for (const voice of this.voices) {
      if (voice.done) continue;
      voice.render(mono);
      for (let frame = 0; frame < mono.length; frame += 1) {
        left[frame] += mono[frame];
        right[frame] += mono[frame];
      }
    }
    this.voices = this.voices.filter((voice) => !voice.done);
  }

  private mixBeeps(): void {
    const { left, right } = this;
    for (const beep of this.beeps) {
      const frames = Math.min(RADIO_AUDIO_PACKET_FRAMES, BEEP_FRAMES - beep.position, beep.stopping ? RAMP_FRAMES : Infinity);
      for (let frame = 0; frame < frames; frame += 1) {
        const sample = BEEP_TONE[beep.position + frame] * (beep.stopping ? 1 - frame / RAMP_FRAMES : 1);
        left[frame] += sample * beep.left;
        right[frame] += sample * beep.right;
      }
      beep.position += frames;
    }
    this.beeps = this.beeps.filter((beep) => !beep.stopping && beep.position < BEEP_FRAMES);
  }
}

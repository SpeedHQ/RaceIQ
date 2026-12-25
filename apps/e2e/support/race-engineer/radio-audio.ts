import type { Page } from "@playwright/test";
import { RADIO_AUDIO_CHANNELS, RADIO_AUDIO_PACKET_BYTES, RADIO_AUDIO_PACKET_MS, RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { readSpeechLog, SPEECH_PITCH_STEP_HZ } from "./speech-rate";

export interface AudioPacket {
  at: number;
  samples: Buffer;
}

export interface Heard {
  text: string;
  startedAt: number;
  endedAt: number;
  ms: number;
}

/** A proximity beep over a line hides its pitch for a moment. */
const BEEP_GAP_MS = 400;

/** Records the radio audio this page is sent. */
export function recordAudio(page: Page): AudioPacket[] {
  const packets: AudioPacket[] = [];
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string" && payload.byteLength === RADIO_AUDIO_PACKET_BYTES) packets.push({ at: Date.now(), samples: payload });
  }));
  return packets;
}

/** Null when the packet is silent. */
function pitchOf(samples: Buffer): number | null {
  const left = (frame: number): number => samples.readInt16LE(frame * RADIO_AUDIO_CHANNELS * 2);
  const frames = samples.byteLength / (RADIO_AUDIO_CHANNELS * 2);
  let first: number | null = null;
  let last = 0;
  let waves = 0;
  for (let frame = 1; frame < frames; frame++) {
    const before = left(frame - 1);
    const after = left(frame);
    if (before >= 0 || after < 0) continue;
    const crossing = frame - 1 + before / (before - after);
    if (first === null) first = crossing;
    else waves++;
    last = crossing;
  }
  return first === null || waves === 0 ? null : (waves * RADIO_AUDIO_SAMPLE_RATE) / (last - first);
}

export const isAudible = ({ samples }: AudioPacket): boolean => pitchOf(samples) !== null;

/** What the scripted voice was heard saying, in order. Static and beeps have no pitch of their own and are left out. */
export function heard(packets: readonly AudioPacket[], speechLog: string): Heard[] {
  const texts = [...readSpeechLog(speechLog)];
  const lines: Heard[] = [];
  for (const { at, samples } of packets) {
    const pitch = pitchOf(samples);
    if (pitch === null) continue;
    const text = texts.find(([, spoken]) => Math.abs(spoken - pitch) < SPEECH_PITCH_STEP_HZ / 5)?.[0];
    if (text === undefined) continue;
    const current = lines.at(-1);
    if (current?.text === text && at - current.endedAt < BEEP_GAP_MS) {
      current.endedAt = at;
      current.ms += RADIO_AUDIO_PACKET_MS;
    } else lines.push({ text, startedAt: at, endedAt: at, ms: RADIO_AUDIO_PACKET_MS });
  }
  return lines.filter(({ ms }) => ms > RADIO_AUDIO_PACKET_MS * 2);
}

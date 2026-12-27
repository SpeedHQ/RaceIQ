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
const STRAY_PACKETS = 2;

/** Packets that carry one pitch, by their place in the stream. */
interface Piece {
  text: string;
  first: number;
  last: number;
  startedAt: number;
  endedAt: number;
}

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
  const pieces: Piece[] = [];
  for (const [index, { at, samples }] of packets.entries()) {
    const pitch = pitchOf(samples);
    if (pitch === null) continue;
    const text = texts.find(([, spoken]) => Math.abs(spoken - pitch) < SPEECH_PITCH_STEP_HZ / 5)?.[0];
    if (text === undefined) continue;
    const current = pieces.at(-1);
    if (current?.text === text && index === current.last + 1) {
      current.last = index;
      current.endedAt = at;
    } else pieces.push({ text, first: index, last: index, startedAt: at, endedAt: at });
  }
  return joinPieces(pieces.filter(({ first, last }) => last - first >= STRAY_PACKETS))
    .map(({ text, first, last, startedAt, endedAt }) => ({ text, startedAt, endedAt, ms: (last - first + 1) * RADIO_AUDIO_PACKET_MS }));
}

/**
 * A beep over speech hides its pitch, or matches another line's for a packet or two, which splits the line being spoken.
 * Gaps are counted in packets because a busy machine delivers them late and in bursts.
 */
function joinPieces(pieces: readonly Piece[]): Piece[] {
  const lines: Piece[] = [];
  for (const piece of pieces) {
    const current = lines.at(-1);
    if (current?.text === piece.text && (piece.first - current.last) * RADIO_AUDIO_PACKET_MS < BEEP_GAP_MS) {
      current.last = piece.last;
      current.endedAt = piece.endedAt;
    } else lines.push(piece);
  }
  return lines;
}

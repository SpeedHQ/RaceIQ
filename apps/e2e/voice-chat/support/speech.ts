import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { speechDir } from "./paths";

const SAMPLE_RATE = 24_000;

export const PHRASES = {
  braking: "Where am I losing time in the braking zones?",
  exit: "How can I get a better exit from the last corner?",
  tyres: "What should I change about my tyre pressures?",
  stop: "Stop there and tell me about the first sector.",
  gear: "Which gear should I use in the slow corner?",
  speed: "Compare my top speed with the reference lap.",
  stray: "Yeah.",
  wake: "Engineer, how is my pace?",
} as const;

export type Phrase = keyof typeof PHRASES;

/** Returns the PCM16 samples of a WAV, whatever chunk order it uses. */
function readWavPcm(bytes: Buffer): Buffer {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(offset + 4);
    // A streamed WAV does not know its length and declares more than it holds.
    if (bytes.toString("ascii", offset, offset + 4) === "data") return bytes.subarray(offset + 8, Math.min(bytes.length, offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

function writeWav(path: string, pcm: Buffer): void {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  writeFileSync(path, Buffer.concat([header, pcm]));
}

export const phrasePath = (phrase: Phrase) => join(speechDir, `phrase-${phrase}.wav`);

/** Builds a fake-microphone file that starts each phrase at its offset in seconds. */
export function microphoneFile(name: string, cues: [seconds: number, phrase: Phrase][], totalSeconds: number): string {
  const pcm = Buffer.alloc(Math.round(totalSeconds * SAMPLE_RATE) * 2);
  let previousEnd = 0;
  for (const [seconds, phrase] of cues) {
    const clip = readWavPcm(readFileSync(phrasePath(phrase)));
    const start = Math.round(seconds * SAMPLE_RATE) * 2;
    if (start < previousEnd) throw new Error(`Cue ${phrase} at ${seconds}s overlaps the previous cue`);
    previousEnd = start + clip.copy(pcm, start);
  }
  const path = join(speechDir, `mic-${name}.wav`);
  writeWav(path, pcm);
  return path;
}

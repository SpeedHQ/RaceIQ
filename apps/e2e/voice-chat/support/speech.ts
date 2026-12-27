import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { speechDir } from "./paths";

const SAMPLE_RATE = 24_000;

export const QUESTION = "Where am I losing time in the braking zones?";
export const questionPath = join(speechDir, "question.wav");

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

/** Builds a fake-microphone file that asks the question after some silence. */
export function questionMicrophone(startSeconds: number, totalSeconds: number): string {
  const pcm = Buffer.alloc(totalSeconds * SAMPLE_RATE * 2);
  readWavPcm(readFileSync(questionPath)).copy(pcm, startSeconds * SAMPLE_RATE * 2);
  const path = join(speechDir, "microphone.wav");
  writeWav(path, pcm);
  return path;
}

import { existsSync, readFileSync } from "node:fs";

/** How long the scripted speech engine talks, so a test can tell a whole sentence from a cut one. */
export const SPEECH_MS_PER_CHARACTER = 30;
/** Above the proximity beep, and inside the band the radio effect lets through. */
export const SPEECH_LOWEST_HZ = 1_200;
export const SPEECH_PITCH_STEP_HZ = 25;

/** The pitch each text was spoken at; empty until the voice has said something. */
export function readSpeechLog(path: string): Map<string, number> {
  if (!existsSync(path)) return new Map();
  return new Map(readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as [string, number]));
}

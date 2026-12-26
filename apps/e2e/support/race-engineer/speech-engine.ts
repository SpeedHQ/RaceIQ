import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { readSpeechLog, SPEECH_LOWEST_HZ, SPEECH_MS_PER_CHARACTER, SPEECH_PITCH_STEP_HZ } from "./speech-rate";

// A stand-in for the installed speech engine: same command line and HTTP call, a quiet tone for a voice.
// Every text gets its own pitch, written to the log, so a test can tell from the radio audio what was said.
const [logPath] = process.argv.slice(2);
const pitches = readSpeechLog(logPath!);

function pitchOf(text: string): number {
  let pitch = pitches.get(text);
  if (pitch === undefined) {
    pitch = SPEECH_LOWEST_HZ + pitches.size * SPEECH_PITCH_STEP_HZ;
    pitches.set(text, pitch);
    appendFileSync(logPath!, `${JSON.stringify([text, pitch])}\n`);
  }
  return pitch;
}

const SAMPLE_RATE = 24_000;

function toneWav(text: string): Buffer {
  const samples = Math.round((text.length * SPEECH_MS_PER_CHARACTER * SAMPLE_RATE) / 1000);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  const pitch = pitchOf(text);
  for (let index = 0; index < samples; index++) wav.writeInt16LE(Math.round(800 * Math.sin((index * 2 * Math.PI * pitch) / SAMPLE_RATE)), 44 + index * 2);
  return wav;
}

const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
createServer(async (request, response) => {
  if (request.method !== "POST") {
    response.end("ready");
    return;
  }
  const form = await new Response(request as unknown as ReadableStream, { headers: { "content-type": request.headers["content-type"] ?? "" } }).formData();
  response.writeHead(200, { "content-type": "audio/wav" });
  response.end(toneWav(String(form.get("text") ?? "")));
}).listen(port, "127.0.0.1");

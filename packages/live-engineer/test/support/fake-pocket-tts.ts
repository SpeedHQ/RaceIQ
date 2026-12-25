import { appendFileSync } from "node:fs";

import { statSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "export-voice") {
  if (statSync(args[1]!).size === 1) {
    console.error("cannot clone voice");
    process.exit(1);
  }
  writeFileSync(args[2]!, new Uint8Array([1, 2, 3, 4]));
  process.exit(0);
}
const port = Number(args[args.indexOf("--port") + 1]);
const voice = args.includes("--default-voice") ? args[args.indexOf("--default-voice") + 1] : "stock";
const language = args.includes("--language") ? args[args.indexOf("--language") + 1] : "english";

const wav = new Uint8Array(46);
const view = new DataView(wav.buffer);
wav.set([0x52, 0x49, 0x46, 0x46], 0);
view.setUint32(4, 38, true);
wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
view.setUint32(16, 16, true);
view.setUint16(20, 1, true);
view.setUint16(22, 1, true);
view.setUint32(24, 24_000, true);
view.setUint32(28, 48_000, true);
view.setUint16(32, 2, true);
view.setUint16(34, 16, true);
wav.set([0x64, 0x61, 0x74, 0x61], 36);
view.setUint32(40, 2, true);

const voiceLog = args.includes("--voice-log") ? args[args.indexOf("--voice-log") + 1] : undefined;
const requestLog = args.includes("--request-log") ? args[args.indexOf("--request-log") + 1] : undefined;
const endlessText = args.includes("--endless-text") ? args[args.indexOf("--endless-text") + 1] : undefined;
if (voiceLog) {
  appendFileSync(voiceLog, `${voice}\n`);
  appendFileSync(`${voiceLog}.languages`, `${language}\n`);
}

const pacing: Record<string, { delayMs: number; lastPull: number }> = {
  "stream:slow": { delayMs: 100, lastPull: 5 },
  "stream:steady": { delayMs: 25, lastPull: 40 },
};
const unendingPacing = { delayMs: 300, lastPull: Number.POSITIVE_INFINITY };

async function sendDelayedChunk(controller: ReadableStreamDefaultController<Uint8Array>, mode: string, pulls: number): Promise<void> {
  const { delayMs, lastPull } = pacing[mode] ?? unendingPacing;
  await Bun.sleep(delayMs);
  if (mode === "stream:crash") process.exit(1);
  if (pulls > lastPull) return controller.close();
  controller.enqueue(new Uint8Array([1, 0]));
}

function streamed(mode: string): Response | Promise<Response> {
  if (mode === "stream:silent") return new Promise<Response>(() => {});
  let pulls = 0;
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      pulls++;
      if (pulls === 1) return controller.enqueue(wav);
      if (mode === "stream:stall") return new Promise<void>(() => {});
      await sendDelayedChunk(controller, mode, pulls);
    },
    cancel() {
      if (requestLog) appendFileSync(requestLog, `cancelled ${mode}\n`);
    },
  }), { headers: { "content-type": "audio/wav" } });
}

Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") return new Response("ok");
    if (request.method === "POST" && url.pathname === "/tts") {
      const form = await request.formData();
      if (!form.get("text") || form.has("voice_url") || form.has("voice_wav") || !voice) return new Response("bad", { status: 400 });
      if (requestLog) appendFileSync(requestLog, `${form.get("text")}\n`);
      const text = String(form.get("text"));
      if (text.startsWith("stream:") || text === endlessText) return streamed(text);
      return new Response(wav, { headers: { "content-type": "audio/wav" } });
    }
    return new Response("missing", { status: 404 });
  },
});

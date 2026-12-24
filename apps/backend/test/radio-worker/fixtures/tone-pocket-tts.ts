import { toneWav } from "./tone";

/** Pocket TTS stand-in whose speech is long enough to hear, unlike the one-sample take of `fake-pocket-tts.ts`. */
const args = process.argv.slice(2);
const wav = toneWav(Number(args[args.indexOf("--speech-ms") + 1]));

Bun.serve({
  hostname: "127.0.0.1",
  port: Number(args[args.indexOf("--port") + 1]),
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/") return new Response("ok");
    if (request.method === "POST" && pathname === "/tts") return new Response(wav, { headers: { "content-type": "audio/wav" } });
    return new Response("missing", { status: 404 });
  },
});

import { parentPort } from "node:worker_threads";
import { sceneDecoders, type SceneDecoder } from "./decoders";
import type { DecodeReply, DecodeRequest } from "./decode-pool";

// Scene decoding is CPU-bound. Running it here keeps the scene worker free to index venues and serve cells.
const port = parentPort!;

port.on("message", async (message: DecodeRequest) => {
  if ("retire" in message) {
    for (const decoder of Object.values<SceneDecoder<never, object>>(sceneDecoders)) decoder.retire?.();
    return;
  }
  const { seq, decoder, input } = message;
  try {
    const { decode, transfer }: SceneDecoder<unknown, object> = sceneDecoders[decoder];
    const result = await decode(input);
    port.postMessage({ seq, result } satisfies DecodeReply, transfer?.(result) ?? []);
  } catch {
    port.postMessage({ seq } satisfies DecodeReply);
  }
});

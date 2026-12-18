import { parentPort } from "node:worker_threads";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerGame } from "@raceiq/shared/games/registry";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { decodeWorkerServerAdapters } from "./server-adapters";
import { sceneDecoders, type SceneDecoders } from "./decoders";
import type { SceneDecoder } from "./scene-decoder";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { DecodeReply, DecodeRequest } from "./decode-pool";

// Scene decoding is CPU-bound. Running it here keeps the scene worker free to index venues and serve cells.
const port = parentPort!;

initGameAdapters(featureFlags().gt7);
for (const adapter of decodeWorkerServerAdapters) {
  registerServerGame(adapter);
  registerGame(adapter);
}

port.on("message", async (message: DecodeRequest) => {
  if ("invalidate" in message) {
    cacheDelete(message.invalidate);
    return;
  }
  if ("retire" in message) {
    for (const decoder of Object.values<SceneDecoder<never, object>>(sceneDecoders)) decoder.retire?.();
    return;
  }
  const { seq, decoder, input } = message;
  try {
    const { decode, transfer }: SceneDecoder<unknown, object> = sceneDecoders[decoder as keyof SceneDecoders];
    const result = await decode(input);
    port.postMessage({ seq, result } satisfies DecodeReply, transfer?.(result) ?? []);
  } catch {
    port.postMessage({ seq } satisfies DecodeReply);
  }
});

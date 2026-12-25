import { runWorkerJob } from "@raceiq/worker-pool/client";
import { defineWorkerJob } from "@raceiq/worker-pool/job";
import type { SceneDecoder } from "./scene-decoder";
import type { SceneDecoders } from "./decoders";

type DecoderInput<K extends keyof SceneDecoders> = SceneDecoders[K] extends SceneDecoder<infer Input, infer _Result> ? Input : never;
type DecoderResult<K extends keyof SceneDecoders> = SceneDecoders[K] extends SceneDecoder<infer _Input, infer Result> ? Result : never;

export function sceneJobToken<K extends keyof SceneDecoders>(decoder: K) {
  return defineWorkerJob<DecoderInput<K>, DecoderResult<K>>(`scene:${decoder}`, "scene-asset");
}

/** Run one registered scene decoder on the worker pool. Scene routes only; RPC-reachable modules must not import this. */
export function decodeSceneOnPool<K extends keyof SceneDecoders>(decoder: K, input: DecoderInput<K>): Promise<DecoderResult<K>> {
  return runWorkerJob(sceneJobToken(decoder), input);
}

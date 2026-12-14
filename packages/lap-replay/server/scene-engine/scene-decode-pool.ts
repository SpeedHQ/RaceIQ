import { decodeOnPool } from "./decode-pool";
import type { SceneDecoder } from "./scene-decoder";
import type { SceneDecoders } from "./decoders";

type DecoderInput<K extends keyof SceneDecoders> = SceneDecoders[K] extends SceneDecoder<infer Input, infer _Result> ? Input : never;
type DecoderResult<K extends keyof SceneDecoders> = SceneDecoders[K] extends SceneDecoder<infer _Input, infer Result> ? Result : never;

/** Run one registered scene decoder on the worker pool. Scene routes only; RPC-reachable modules must not import this. */
export function decodeSceneOnPool<K extends keyof SceneDecoders>(decoder: K, input: DecoderInput<K>): Promise<DecoderResult<K>> {
  return decodeOnPool<DecoderInput<K>, DecoderResult<K>>(decoder, input);
}

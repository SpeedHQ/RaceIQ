import { evoAssetDecoder, evoGroundTileDecoder, evoSatelliteDecoder } from "../evo-scene-resources";
import { f1CircuitDecoder } from "../f1-scene-resources";

/**
 * CPU-bound decoding of a game's installed content, run on the decode worker pool.
 * `Input` and `Result` cross a thread boundary: both must be structured-cloneable.
 */
export interface SceneDecoder<Input, Result extends object> {
  decode(input: Input): Result | Promise<Result>;
  /** Buffers of `result` to move to the caller instead of copying them. */
  transfer?(result: Result): ArrayBuffer[];
  /** Release installed-content handles kept between jobs; called when an installation is retired. */
  retire?(): void;
}

/** Every decoder a pool worker can run. A game adds its decoders here. */
export const sceneDecoders = {
  "evo-asset": evoAssetDecoder,
  "evo-ground-tile": evoGroundTileDecoder,
  "evo-satellite": evoSatelliteDecoder,
  "f1-circuit": f1CircuitDecoder,
};

export type SceneDecoders = typeof sceneDecoders;

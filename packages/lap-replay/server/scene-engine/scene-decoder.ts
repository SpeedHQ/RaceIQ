/**
 * CPU-bound decoding of a game's installed content, run on the backend worker pool.
 * `Input` and `Result` cross a thread boundary: both must be structured-cloneable.
 */
export interface SceneDecoder<Input, Result extends object> {
  decode(input: Input): Result | Promise<Result>;
  /** Buffers of `result` to move to the caller instead of copying them. */
  transfer?(result: Result): ArrayBuffer[];
  /** Release installed-content handles kept between jobs; called when an installation is retired. */
  retire?(): void;
}

import { Data } from "effect";
import type { PaintDesign, PaintErrorCode } from "../contracts";

/** A refusal the driver or the AI can act on; anything else is a defect. */
export class PaintFailure extends Data.TaggedError("PaintFailure")<{
  readonly code: PaintErrorCode;
  readonly message: string;
  /** The design as it is now, sent with `stale_revision`. */
  readonly design?: PaintDesign;
}> {}

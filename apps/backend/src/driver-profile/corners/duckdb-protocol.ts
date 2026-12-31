import type { CornerFrameColumns } from "./frames";
import type { CornerQueryLap, CornerQueryResult } from "./query-sql";

/** Handled one at a time, in order; every request gets exactly one reply. */
export type CornerWorkerRequest =
  | { type: "open"; root: string }
  | { type: "append"; frames: CornerFrameColumns }
  /** Writes the appended frames to one file. */
  | { type: "write"; path: string }
  | { type: "discard" }
  | { type: "query"; files: readonly string[]; laps: readonly CornerQueryLap[] }
  | { type: "close" };

export type CornerQueryReply =
  | { type: "result"; result: CornerQueryResult }
  /** Nothing was computed because these files cannot be read. */
  | { type: "unreadable"; files: string[] };

export type CornerWorkerReply = { type: "done" } | CornerQueryReply | { type: "error"; message: string };

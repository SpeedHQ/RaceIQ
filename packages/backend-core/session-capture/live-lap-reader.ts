import { open } from "node:fs/promises";
import { Data, Effect } from "effect";
import { iterateSessionCaptureRecords, PARSER_BOOTSTRAP_VERSION } from "@raceiq/capture-formats/session/framing";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveLapSnapshot } from "../telemetry/pipeline-ports";
import { parseReplayFrame, trimRunningStartPackets } from "../db/telemetry-replay-storage";

export type LiveLapReadResult =
  | {
    readonly status: "ok";
    readonly packets: TelemetryPacket[];
    /** Native frames read from the lap, including those that produce no packet. */
    readonly frameCount: number;
    /** The confirmed bytes the packets were decoded from. */
    readonly capture: Buffer;
  }
  | { readonly status: "unavailable"; readonly reason: string };

class LiveLapUnavailable extends Data.TaggedError("LiveLapUnavailable")<{ readonly reason: string; readonly cause?: unknown }> {}

const NOT_ENOUGH = "Not enough of this lap has been recorded yet";
const UNREADABLE = "The lap recording cannot be read";

const attempt = <A>(thunk: () => Promise<A>) => Effect.tryPromise({
  try: thunk,
  catch: (cause) => cause instanceof LiveLapUnavailable ? cause : new LiveLapUnavailable({ reason: UNREADABLE, cause }),
});

const readBytes = (path: string, length: number) => Effect.acquireUseRelease(
  attempt(() => open(path, "r")),
  (file) => attempt(async () => {
    const bytes = Buffer.allocUnsafe(length);
    for (let offset = 0; offset < length;) {
      const { bytesRead } = await file.read(bytes, offset, length - offset, offset);
      if (bytesRead === 0) throw new LiveLapUnavailable({ reason: UNREADABLE });
      offset += bytesRead;
    }
    return bytes;
  }),
  (file) => Effect.promise(() => file.close().catch(() => {})),
);

function decode(snapshot: LiveLapSnapshot, capture: Buffer): { packets: TelemetryPacket[]; frameCount: number } {
  const game = getServerGame(snapshot.gameId);
  const limit = snapshot.ownedFrameCount ?? Number.POSITIVE_INFINITY;
  const packets: TelemetryPacket[] = [];
  let state: unknown = game.createParserState?.() ?? null;
  let initialized = game.parserStateIsFrameLocal === true;
  let inContext = false;
  let frameCount = 0;
  for (const record of iterateSessionCaptureRecords(capture, undefined, { strict: false })) {
    if (record.kind === "segment-boundary") {
      state = game.createParserState?.() ?? null;
      initialized = game.parserStateIsFrameLocal === true;
      inContext = false;
    } else if (record.kind === "parser-bootstrap") {
      if (record.gameId !== snapshot.gameId || record.formatVersion !== PARSER_BOOTSTRAP_VERSION || !game.restoreParserCheckpoint) {
        throw new Error(`Parser checkpoint restore unavailable for ${snapshot.gameId}`);
      }
      state = game.restoreParserCheckpoint(state, record.payload);
      if (state === null && !game.parserStateIsFrameLocal) throw new Error(`Invalid parser checkpoint for ${snapshot.gameId}`);
      initialized = true;
      inContext = false;
    } else if (record.kind === "segment-context") {
      inContext = true;
    } else if (record.kind === "segment-context-end") {
      inContext = false;
    } else if (record.kind === "frame") {
      if (record.offset < snapshot.ownedByteOffset) {
        if (state === null) continue;
        if (inContext) parseReplayFrame(record.frame, game, state, record.frameTimeMs);
        else {
          try { game.primeParserState(record.frame, state); } catch { /* A malformed frame must not hide the lap. */ }
        }
        continue;
      }
      // Without the state the live parser had here, values such as names and session data would be wrong.
      if (!initialized) throw new LiveLapUnavailable({ reason: "This lap recording has no parser starting state" });
      if (frameCount >= limit) break;
      const packet = parseReplayFrame(record.frame, game, state, record.frameTimeMs);
      frameCount++;
      if (packet) packets.push(packet);
    }
  }
  trimRunningStartPackets(packets, game);
  return { packets, frameCount };
}

/**
 * Decodes the confirmed part of a lap that may still be recording. Opens the file read-only and
 * asks nothing of the recorder. Every failure is returned as `unavailable`.
 */
export function readLiveLap(snapshot: LiveLapSnapshot): Promise<LiveLapReadResult> {
  const end = Math.min(snapshot.writtenBytes, snapshot.candidateStartLocalOffset ?? snapshot.writtenBytes);
  if (end <= snapshot.ownedByteOffset) return Promise.resolve({ status: "unavailable", reason: NOT_ENOUGH });
  return Effect.runPromise(readBytes(snapshot.path, end).pipe(
    Effect.flatMap((capture) => Effect.try({
      try: () => ({ ...decode(snapshot, capture), capture }),
      catch: (cause) => cause instanceof LiveLapUnavailable ? cause : new LiveLapUnavailable({ reason: UNREADABLE, cause }),
    })),
    Effect.map((lap): LiveLapReadResult => lap.packets.length > 0
      ? { status: "ok", ...lap }
      : { status: "unavailable", reason: NOT_ENOUGH }),
    Effect.catch((error) => Effect.succeed<LiveLapReadResult>({ status: "unavailable", reason: error.reason })),
  ));
}

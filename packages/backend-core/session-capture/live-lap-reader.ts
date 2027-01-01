import { open } from "node:fs/promises";
import { Data, Effect } from "effect";
import { iterateSessionCaptureRecords, PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveLapSnapshot } from "../telemetry/pipeline-ports";
import { parseReplayFrame, trimRunningStartPackets } from "../db/telemetry-replay-storage";
import { resumeParserCheckpoint } from "./parser-bootstrap";

type LiveLapReadResult =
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

type ServerGame = ReturnType<typeof getServerGame>;
type FrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;
type BootstrapRecord = Extract<SessionCaptureRecord, { kind: "parser-bootstrap" }>;

interface SegmentParser {
  state: unknown;
  initialized: boolean;
  inContext: boolean;
}

const startSegment = (game: ServerGame): SegmentParser => ({
  state: game.createParserState?.() ?? null,
  initialized: game.parserStateIsFrameLocal === true,
  inContext: false,
});

function restoreCheckpoint(game: ServerGame, gameId: GameId, state: unknown, { gameId: recordedGameId, formatVersion, payload }: BootstrapRecord): SegmentParser {
  if (recordedGameId !== gameId || formatVersion !== PARSER_BOOTSTRAP_VERSION) {
    throw new Error(`Parser checkpoint restore unavailable for ${gameId}`);
  }
  const restored = resumeParserCheckpoint(game, state, payload);
  if (restored === null && !game.parserStateIsFrameLocal) throw new Error(`Invalid parser checkpoint for ${gameId}`);
  return { state: restored, initialized: true, inContext: false };
}

function parserAfter(record: Exclude<SessionCaptureRecord, FrameRecord>, parser: SegmentParser, game: ServerGame, gameId: GameId): SegmentParser {
  switch (record.kind) {
    case "segment-boundary": return startSegment(game);
    case "parser-bootstrap": return restoreCheckpoint(game, gameId, parser.state, record);
    case "segment-context": return { ...parser, inContext: true };
    case "segment-context-end": return { ...parser, inContext: false };
    default: return parser;
  }
}

/** Feeds a frame recorded before the lap to the parser, which only keeps the state it leaves behind. */
function primeParser({ frame, frameTimeMs }: FrameRecord, { state, inContext }: SegmentParser, game: ServerGame): void {
  if (state === null) return;
  if (inContext) {
    parseReplayFrame(frame, game, state, frameTimeMs);
    return;
  }
  try { game.primeParserState(frame, state); } catch { /* A malformed frame must not hide the lap. */ }
}

function decode({ gameId, ownedByteOffset, ownedFrameCount }: LiveLapSnapshot, capture: Buffer): { packets: TelemetryPacket[]; frameCount: number } {
  const game = getServerGame(gameId);
  const limit = ownedFrameCount ?? Number.POSITIVE_INFINITY;
  const packets: TelemetryPacket[] = [];
  let parser = startSegment(game);
  let frameCount = 0;
  for (const record of iterateSessionCaptureRecords(capture, undefined, { strict: false })) {
    if (record.kind !== "frame") {
      parser = parserAfter(record, parser, game, gameId);
      continue;
    }
    if (record.offset < ownedByteOffset) {
      primeParser(record, parser, game);
      continue;
    }
    // Without the state the live parser had here, values such as names and session data would be wrong.
    if (!parser.initialized) throw new LiveLapUnavailable({ reason: "This lap recording has no parser starting state" });
    if (frameCount >= limit) break;
    const packet = parseReplayFrame(record.frame, game, parser.state, record.frameTimeMs);
    frameCount++;
    if (packet) packets.push(packet);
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

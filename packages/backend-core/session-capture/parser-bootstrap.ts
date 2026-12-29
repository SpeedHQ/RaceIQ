import { PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { GameId } from "@raceiq/shared/games/ids";

type ParserBootstrapRecord = Extract<SessionCaptureRecord, { kind: "parser-bootstrap" }>;

/** Restores parser state from a recorded checkpoint; `reader` names the caller in the mismatch error. */
export function restoreParserBootstrap(
  game: ServerGameAdapter,
  gameId: GameId,
  state: unknown,
  record: ParserBootstrapRecord,
  reader: "recording" | "replay" | "benchmark",
): unknown {
  if (record.gameId !== gameId || record.formatVersion !== PARSER_BOOTSTRAP_VERSION) {
    throw new Error(`Parser bootstrap does not match ${reader} game`);
  }
  if (!game.restoreParserCheckpoint) throw new Error(`Parser checkpoint restore unavailable for ${gameId}`);
  return game.restoreParserCheckpoint(state, record.payload);
}

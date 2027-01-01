import type { ScreenPenalty, ScreenReading } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

type RaceProgress = Pick<TelemetryPacket, "gameId" | "LapNumber" | "RacePosition" | "CurrentRaceTime">;

const GAME_BYTES = 331;
const MAGIC = 0x52535152;
const VERSION = 1;
const READING_BYTES = 17;
/** Offsets after the game's own bytes. */
const AT = { magic: 0, version: 4, totalLaps: 5, compound: 7, penalty: 8, penaltyValue: 9 } as const;
/** Stored by position; only ever append. */
const COMPOUNDS = [null, "soft", "medium", "hard", "wet"] as const;
const PENALTIES = ["unknown", "none", "time", "drive-through", "mi", "km"] as const;

function storedPenalty(penalty: ScreenReading["penalty"]): { kind: (typeof PENALTIES)[number]; value: number } {
  if (penalty === null) return { kind: "unknown", value: 0 };
  if (penalty === "none") return { kind: "none", value: 0 };
  if (penalty.kind === "time") return { kind: "time", value: penalty.seconds };
  return penalty.kind === "distance" ? { kind: penalty.unit, value: penalty.value } : { kind: "drive-through", value: 0 };
}

/**
 * The frame as it is recorded: the game's bytes, then the reading. Parsers accept up to 400 bytes, so
 * versions without this reading still open the recording. `readingAt` gets what decides whether the last
 * reading still belongs to this frame.
 */
export function withScreenReading(frame: Buffer, readingAt: (progress: RaceProgress) => ScreenReading | null): Buffer {
  if (frame.length !== GAME_BYTES) return frame;
  const reading = readingAt({ gameId: "fm-2023", LapNumber: frame.readUInt16LE(300), RacePosition: frame.readUInt8(302), CurrentRaceTime: frame.readFloatLE(296) });
  if (!reading) return frame;
  if (reading.totalLaps === null && reading.tireCompound === null && reading.penalty === null) return frame;
  const stored = Buffer.allocUnsafe(GAME_BYTES + READING_BYTES);
  frame.copy(stored);
  const penalty = storedPenalty(reading.penalty);
  stored.writeUInt32LE(MAGIC, GAME_BYTES + AT.magic);
  stored.writeUInt8(VERSION, GAME_BYTES + AT.version);
  stored.writeUInt16LE(reading.totalLaps ?? 0, GAME_BYTES + AT.totalLaps);
  stored.writeUInt8(COMPOUNDS.indexOf(reading.tireCompound), GAME_BYTES + AT.compound);
  stored.writeUInt8(PENALTIES.indexOf(penalty.kind), GAME_BYTES + AT.penalty);
  stored.writeDoubleLE(penalty.value, GAME_BYTES + AT.penaltyValue);
  return stored;
}

function readPenalty(kind: (typeof PENALTIES)[number] | undefined, value: number): ScreenPenalty | null | undefined {
  switch (kind) {
    case "none": return null;
    case "time": return { kind, seconds: value };
    case "drive-through": return { kind };
    case "mi":
    case "km": return { kind: "distance", value, unit: kind };
    default: return undefined;
  }
}

/** The recorded values; empty for a frame without a reading. */
export function readScreenReading(frame: Buffer): Pick<TelemetryPacket, "screenTotalLaps" | "screenTireCompound" | "screenPenalty"> {
  if (frame.length !== GAME_BYTES + READING_BYTES || frame.readUInt32LE(GAME_BYTES + AT.magic) !== MAGIC || frame[GAME_BYTES + AT.version] !== VERSION) return {};
  const totalLaps = frame.readUInt16LE(GAME_BYTES + AT.totalLaps);
  const compound = COMPOUNDS[frame[GAME_BYTES + AT.compound]!];
  const penalty = readPenalty(PENALTIES[frame[GAME_BYTES + AT.penalty]!], frame.readDoubleLE(GAME_BYTES + AT.penaltyValue));
  return {
    ...(totalLaps > 0 && { screenTotalLaps: totalLaps }),
    ...(compound && { screenTireCompound: compound }),
    ...(penalty !== undefined && { screenPenalty: penalty }),
  };
}

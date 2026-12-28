import { readFileSync } from "node:fs";
import { decompressIfGzipSync } from "@raceiq/capture-formats/session/framing";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import { detectCaptureLaps } from "@raceiq/backend-core/session-capture/capture-lap-detection";
import { parseRawLapFrames } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter, type CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { seedCaptureFrames } from "./seed-capture";

const SESSIONS_DIR = "packages/test-fixtures/artifacts/sessions";

export const RACING_LINE_FIXTURES = {
  "ac-evo": { gameId: "ac-evo", file: "session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz" },
  acc: { gameId: "acc", file: "acc-2026-04-23T16-42-16-158Z.bin.gz" },
  "fm-2023": { gameId: "fm-2023", file: "fm-2023-2026-04-09T21-55-03-186Z.bin.gz" },
} as const satisfies Record<string, { gameId: GameId; file: string }>;

export type RacingLineFixtureName = keyof typeof RACING_LINE_FIXTURES;

export interface DecodedLap {
  id: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  invalidReason: string | null;
  classification: CapturedLap["classification"];
  telemetry: TelemetryPacket[];
}

export interface DecodedFixture {
  gameId: GameId;
  trackId: string;
  carId: string;
  laps: DecodedLap[];
}

const converted = new Map<RacingLineFixtureName, Promise<{ path: string; cleanup(): void }>>();

export function convertedRacingLineFixture(name: RacingLineFixtureName): Promise<{ path: string; cleanup(): void }> {
  let pending = converted.get(name);
  if (!pending) {
    const { gameId, file } = RACING_LINE_FIXTURES[name];
    pending = convertSeedFramesToSparse(gameId, seedCaptureFrames(decompressIfGzipSync(Buffer.from(readFileSync(`${SESSIONS_DIR}/${file}`)))));
    process.once("exit", () => void pending?.then((value) => value.cleanup()));
    converted.set(name, pending);
  }
  return pending;
}

/** Decodes a fixture's laps the way import and lap reads do, without touching the database. */
export async function decodeRacingLineFixture(name: RacingLineFixtureName): Promise<DecodedFixture> {
  const { gameId } = RACING_LINE_FIXTURES[name];
  const { path } = await convertedRacingLineFixture(name);
  const db = new CapturingDbAdapter();
  await detectCaptureLaps({ rawFile: path, source: null, gameId, carId: "", trackId: "" }, getServerGame(gameId), db);
  const session = db.sessions[0];
  if (!session) throw new Error(`${name}: capture produced no session`);
  const source = { rawFile: path, source: null, gameId, carId: session.carId, trackId: session.trackId };
  const laps = await Promise.all(db.laps.map(async (lap, index): Promise<DecodedLap> => ({
    id: index + 1,
    lapNumber: lap.lapNumber,
    lapTime: lap.lapTime,
    isValid: lap.isValid,
    invalidReason: lap.invalidReason,
    classification: lap.classification,
    telemetry: await parseRawLapFrames(source, lap.rawByteOffset!, lap.rawFrameCount),
  })));
  return { gameId, trackId: session.trackId, carId: session.carId, laps };
}

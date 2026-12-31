import { F1_HEADER_SIZE, F1_PACKET_IDS, parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { LapSetup } from "@raceiq/online/server/payload";
import type { F1CarSetup } from "@raceiq/shared/telemetry/f1-2025";

const SETUP_BYTES = 50;
/** F1 25 repeats the setup twice a second. A later first one no longer says what the lap started with. */
const FIRST_SETUP_WITHIN_SECONDS = 1;

function toLapSetup(setup: F1CarSetup): LapSetup {
  const content = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(setup).sort(([left], [right]) => left < right ? -1 : 1))), "utf8");
  return { content, sha256: new Bun.CryptoHasher("sha256").update(content).digest("hex") };
}

function breaksLapSetup(entry: Buffer | null, current: Buffer, secondsIntoLap: number): boolean {
  if (entry) return !entry.equals(current);
  return secondsIntoLap > FIRST_SETUP_WITHIN_SECONDS || current.every((byte) => byte === 0);
}

/** The driver's own setup when it was known at the start of the lap and stayed the same until the end, otherwise null. */
export function readF1LapSetup(native: Buffer): LapSetup | null {
  const game = getServerGame("f1-2025");
  const state = game.createParserState();
  let lapStart: number | null = null;
  let entry: Buffer | null = null;
  let setup: F1CarSetup | null = null;
  let isInContext = false;
  for (const record of iterateSessionCaptureRecords(native, 0, { strict: true })) {
    if (record.kind === "segment-context") isInContext = true;
    else if (record.kind === "segment-context-end") isInContext = false;
    if (record.kind !== "frame") continue;
    const { packetId, playerCarIndex, sessionTime } = parseF1Header(record.frame);
    setup ??= game.tryParse(record.frame, state, record.frameTimeMs)?.f1?.setup ?? null;
    if (isInContext) continue;
    lapStart ??= sessionTime;
    if (packetId !== F1_PACKET_IDS.CAR_SETUP) continue;
    const at = F1_HEADER_SIZE + playerCarIndex * SETUP_BYTES;
    const current = record.frame.subarray(at, at + SETUP_BYTES);
    if (breaksLapSetup(entry, current, sessionTime - lapStart)) return null;
    entry = current;
  }
  return entry && setup ? toLapSetup(setup) : null;
}

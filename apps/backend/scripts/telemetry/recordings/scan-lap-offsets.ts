/**
 * Scan a session bin and report LapNumber transitions with their byte offsets.
 * Usage: bun run apps/backend/scripts/telemetry/recordings/scan-lap-offsets.ts <sessionId>
 */
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";
import { loadSessionCapture } from "./session-capture-file";

const { sess, buf } = await loadSessionCapture(Number(process.argv[2]));
console.log("File:", sess.rawFile);
console.log("Size:", buf.length);

const adapter = getServerGame(sess.gameId as any);
const state = adapter.createParserState?.() ?? null;

let off = 0;
if (buf.readUInt32LE(0) === META_FRAME_MAGIC) off = 8 + buf.readUInt32LE(4);

let prevLap = -999;
let frameIdx = 0;
const seenLaps = new Set<number>();
while (off + 4 <= buf.length) {
  const len = buf.readUInt32LE(off);
  if (off + 4 + len > buf.length) break;
  const frameStart = off;
  const sourceFrame = buf.subarray(off + 4, off + 4 + len);
  off += 4 + len;
  try {
    const pkt: any = adapter.tryParse(sourceFrame, state);
    if (pkt && pkt.LapNumber !== prevLap) {
      seenLaps.add(pkt.LapNumber);
      console.log(`  Frame ${frameIdx}: offset=${frameStart} LapNumber=${pkt.LapNumber} CurrentLap=${pkt.CurrentLap?.toFixed(2)} Distance=${pkt.DistanceTraveled?.toFixed(0)}`);
      prevLap = pkt.LapNumber;
    }
  } catch { /* skip */ }
  frameIdx++;
}
console.log("Unique LapNumbers seen:", [...seenLaps].sort((a,b) => a-b));
console.log(`Total frames: ${frameIdx}`);
process.exit(0);
